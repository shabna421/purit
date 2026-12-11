import React, { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTenancy } from '../contexts';
import { useAuth } from '../contexts';
import { useRealtimeData } from '../contexts/RealtimeDataContext';
import { saleService } from '../services/saleService';
import { inventoryService } from '../services/inventoryService';
import { Customer, Item, PaymentRecord, Sale } from '../types';
import { calculateRepurchasePredictions, ProductRepurchasePrediction } from '../utils/repurchasePrediction';
import { 
  Plus, Search, User, Users, Phone, MapPin, X, Loader2, Pencil, Wallet, HandCoins, RotateCcw, Calendar, 
  Trash2, BookOpen, Download, ShoppingCart, Coins, Clock, CreditCard, 
  BarChart2, FileText, MinusCircle, CircleDollarSign, MoreVertical, Repeat,
  ArrowDownWideNarrow, Receipt, ExternalLink
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { format, startOfMonth, endOfMonth, subMonths, parseISO, startOfDay, endOfDay } from 'date-fns';
import { useNotifications } from '../notifications';
import { formatCurrency, formatStatCurrency } from '../utils/currency';
import { sortCustomersNewestFirst } from '../utils/customers';
import { getItemDisplayName, isFiveLtrFoamItem } from '../utils/items';
import { formatNumericInput, parseNumericInput } from '../utils/numbers';
import { CustomerLedgerModal } from '../components/CustomerLedgerModal';
import { CustomerReorderTimelineTable } from '../components/repurchase/CustomerReorderTimelineTable';
import { CustomerReorderModal } from '../components/repurchase/CustomerReorderModal';
import { ProductPurchaseHistoryModal } from '../components/repurchase/ProductPurchaseHistoryModal';
import SuperDeleteConfirmModal from '../components/SuperDeleteConfirmModal';
import { DispenserRecord, DEFAULT_DISPENSERS } from './DispensersPage';

function formatReference(referenceId?: string) {
  if (!referenceId) return '-';
  return `#${referenceId.slice(-6).toUpperCase()}`;
}

function labelForPaymentRecord(record: PaymentRecord) {
  switch (record.direction) {
    case 'payment_received':
      return 'Due Collected';
    case 'balance_added':
      return 'Manual Adjustment';
    case 'write_off':
      return 'Balance Reduction';
    case 'sale_due_added':
      return 'Sale Created';
    case 'sale_due_updated':
      return 'Sale Updated';
    case 'return_refund':
      return 'Return / Refund';
    default:
      return 'Balance Change';
  }
}

const emptyCustomerForm: Partial<Customer> = {
  name: '',
  shopName: '',
  phone: '',
  email: '',
  address: '',
  route: '',
  balance: 0,
  gstin: '',
};

type CustomerViewMode = 'all' | 'highest-due' | 'all-dues-items';

interface DueBillItemDetail {
  itemId: string;
  itemName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
}

interface DueBillSummary {
  id: string;
  billNumber: string;
  timestamp: number;
  status: 'unpaid' | 'partial';
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
  items: DueBillItemDetail[];
}

interface SaleDueBreakdown {
  rawDueAmount: number;
  foamDueAmount: number;
  otherDueAmount: number;
  adjustedTotalAmount: number;
  adjustedPaidAmount: number;
  nonFoamItems: DueBillItemDetail[];
  hadItems: boolean;
}

function computeSaleDueBreakdown(
  sale: Sale,
  productCatalogMap: Map<string, Item>
): SaleDueBreakdown | null {
  if (!sale.customerId || sale.status === 'cancelled') return null;
  const totalAmount = Number(sale.totalAmount) || 0;
  const paidAmount = sale.paymentType === 'cash' ? totalAmount : Math.max(0, Number(sale.paidAmount) || 0);
  const rawDueAmount = Math.round((totalAmount - paidAmount) * 100) / 100;
  if (rawDueAmount <= 0.001) return null;

  const rawLines = sale.items || [];
  const hadItems = rawLines.length > 0;
  let foamSubtotal = 0;
  let otherSubtotal = 0;
  const nonFoamItems: DueBillItemDetail[] = [];

  rawLines.forEach((line) => {
    const product = productCatalogMap.get(line.itemId);
    const rawName = product ? getItemDisplayName(product) : 'Unknown Item';
    const itemName = rawName.replace(/\\/g, '').trim() || 'Unknown Item';
    const quantity = Number(line.quantity) || 0;
    const unitPrice = Number(line.unitPrice) || 0;
    const subtotal = Number(line.subtotal) || quantity * unitPrice;

    if (isFiveLtrFoamItem(product?.name) || isFiveLtrFoamItem(itemName)) {
      foamSubtotal += subtotal;
      return;
    }

    otherSubtotal += subtotal;
    nonFoamItems.push({
      itemId: line.itemId,
      itemName,
      unit: product?.unit || '',
      quantity,
      unitPrice,
      subtotal,
    });
  });

  const itemsSubtotal = foamSubtotal + otherSubtotal;
  if (foamSubtotal <= 0 || itemsSubtotal <= 0) {
    return {
      rawDueAmount,
      foamDueAmount: 0,
      otherDueAmount: rawDueAmount,
      adjustedTotalAmount: totalAmount,
      adjustedPaidAmount: paidAmount,
      nonFoamItems,
      hadItems,
    };
  }

  if (otherSubtotal <= 0 || nonFoamItems.length === 0) {
    return {
      rawDueAmount,
      foamDueAmount: rawDueAmount,
      otherDueAmount: 0,
      adjustedTotalAmount: 0,
      adjustedPaidAmount: 0,
      nonFoamItems: [],
      hadItems,
    };
  }

  const foamRatio = foamSubtotal / itemsSubtotal;
  const otherRatio = 1 - foamRatio;
  const foamDueAmount = Math.round(rawDueAmount * foamRatio * 100) / 100;
  const otherDueAmount = Math.round((rawDueAmount - foamDueAmount) * 100) / 100;
  const adjustedTotalAmount = Math.round(totalAmount * otherRatio * 100) / 100;
  const adjustedPaidAmount = Math.max(0, Math.round((adjustedTotalAmount - otherDueAmount) * 100) / 100);

  return {
    rawDueAmount,
    foamDueAmount,
    otherDueAmount,
    adjustedTotalAmount,
    adjustedPaidAmount,
    nonFoamItems,
    hadItems,
  };
}

export default function CustomersPage() {
  const navigate = useNavigate();
  const { currentOrg } = useTenancy();
  const { user } = useAuth();
  const { success, error: notifyError } = useNotifications();
  const { customers, loading, sales, items, payments, refreshData, refreshCustomers } = useRealtimeData();
  const productCatalogMap = useMemo(() => new Map((items || []).map((i) => [i.id, i])), [items]);
  const [searchTerm, setSearchTerm] = useState('');
  const [viewMode, setViewMode] = useState<CustomerViewMode>('all');
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const [expandedPredCards, setExpandedPredCards] = useState<Record<string, boolean>>({});

  // Reorder Mode & Product Drill-down State
  const [searchParams] = useSearchParams();
  const [selectedCustomerForReorder, setSelectedCustomerForReorder] = useState<Customer | null>(null);
  const [selectedProductForHistory, setSelectedProductForHistory] = useState<{
    customer: Customer;
    prediction: ProductRepurchasePrediction;
  } | null>(null);

  useEffect(() => {
    if (searchParams.get('reorder') === 'true' && customers.length > 0) {
      // Pick first customer with sales or first customer
      const target = customers.find((c) => {
        const s = sales?.filter((x) => x.customerId === c.id) || [];
        return s.length > 0;
      }) || customers[0];
      if (target) {
        setSelectedCustomerForReorder(target);
      }
    }
  }, [searchParams, customers, sales]);

  useEffect(() => {
    const handleToggle = (e: any) => {
      const target = customers.find((c) => {
        const s = sales?.filter((x) => x.customerId === c.id) || [];
        return s.length > 0;
      }) || customers[0];
      if (target) {
        setSelectedCustomerForReorder(target);
      }
    };
    window.addEventListener('purity:toggle-reorder', handleToggle);
    return () => window.removeEventListener('purity:toggle-reorder', handleToggle);
  }, [customers, sales]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest('.customer-actions-menu')) {
        setActiveMenuId(null);
      }
    };
    if (activeMenuId) {
      document.addEventListener('click', handleClickOutside);
      return () => document.removeEventListener('click', handleClickOutside);
    }
  }, [activeMenuId]);
  const dispStorageKey = `purit_dispensers_${currentOrg?.id || 'default'}`;
  const [dispenserRecords, setDispenserRecords] = useState<DispenserRecord[]>(() => {
    try {
      const saved = localStorage.getItem(dispStorageKey);
      if (saved) return JSON.parse(saved);
      return DEFAULT_DISPENSERS;
    } catch {
      return DEFAULT_DISPENSERS;
    }
  });

  useEffect(() => {
    const handleSync = (e: any) => {
      if (e?.detail) {
        setDispenserRecords(e.detail);
      } else {
        try {
          const saved = localStorage.getItem(dispStorageKey);
          if (saved) setDispenserRecords(JSON.parse(saved));
        } catch {}
      }
    };
    const handleCustomerDispensersSync = (e: any) => {
      if (e?.detail && typeof e.detail === 'object') {
        setDispensers(e.detail);
      } else {
        try {
          const saved = localStorage.getItem('purit_customer_dispensers');
          setDispensers(saved ? JSON.parse(saved) : {});
        } catch {}
      }
    };
    const handleStorageSync = (e: StorageEvent) => {
      if (!e.key || e.key === dispStorageKey) {
        handleSync(null);
      }
      if (!e.key || e.key === 'purit_customer_dispensers') {
        handleCustomerDispensersSync(null);
      }
    };
    window.addEventListener('purit_dispensers_updated', handleSync);
    window.addEventListener('purit_customer_dispensers_updated', handleCustomerDispensersSync);
    window.addEventListener('storage', handleStorageSync);
    return () => {
      window.removeEventListener('purit_dispensers_updated', handleSync);
      window.removeEventListener('purit_customer_dispensers_updated', handleCustomerDispensersSync);
      window.removeEventListener('storage', handleStorageSync);
    };
  }, [dispStorageKey]);

  const [dispensers, setDispensers] = useState<Record<string, { td: number; fhb: number }>>(() => {
    try {
      const saved = localStorage.getItem('purit_customer_dispensers');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const updateDispenser = (customerId: string, type: 'td' | 'fhb', delta: number) => {
    const cust = customers.find((c) => c.id === customerId);
    const isKattan = cust?.name?.toLowerCase().includes('kattan') || cust?.shopName?.toLowerCase().includes('kattan');
    
    // Find customer's assigned records in dispenserRecords
    const assigned = dispenserRecords.filter((d) => {
      if (d.customerId && d.customerId === customerId) return true;
      if (!d.customerName || !cust) return false;
      const target = d.customerName.toLowerCase().trim();
      const cName = (cust.name || '').toLowerCase().trim();
      const sName = (cust.shopName || '').toLowerCase().trim();
      return (
        (cName && (target === cName || cName.includes(target) || target.includes(cName))) ||
        (sName && target === sName)
      );
    });

    const custTd = assigned.find((d) => {
      const n = d.itemName.toLowerCase();
      return n.includes('td') || n.includes('tissue');
    });
    const custFhb = assigned.find((d) => {
      const n = d.itemName.toLowerCase();
      return n.includes('fhb') || n.includes('foam');
    });

    const defaultTd = custTd?.quantity ?? (isKattan ? 3 : 0);
    const defaultFhb = custFhb?.quantity ?? (isKattan ? 2 : 0);
    const defaultForCust = { td: defaultTd, fhb: defaultFhb };

    const current = dispensers[customerId] || defaultForCust;
    const currentCount = current[type] ?? 0;
    if (delta < 0 && currentCount <= 0) return;

    const newCount = Math.max(0, currentCount + delta);
    const actualDelta = newCount - currentCount;
    if (actualDelta === 0) return;

    // Pure state updater
    setDispensers((prev) => {
      const prevCustomer = prev[customerId] || defaultForCust;
      return {
        ...prev,
        [customerId]: {
          ...prevCustomer,
          [type]: newCount,
        },
      };
    });

    try {
      const updatedAll = {
        ...dispensers,
        [customerId]: {
          ...current,
          [type]: newCount,
        },
      };
      localStorage.setItem('purit_customer_dispensers', JSON.stringify(updatedAll));
    } catch (e) {
      console.error(e);
    }

    // Sync with purit_dispensers localStorage list
    try {
      const rawDisp = localStorage.getItem(dispStorageKey);
      let dispList: DispenserRecord[] = rawDisp ? JSON.parse(rawDisp) : [...dispenserRecords];

      // Match the customer's dispenser record if it exists
      const targetCustIndex = dispList.findIndex((d) => {
        const cName = (cust?.name || '').toLowerCase();
        const matchesCust = (d.customerId && d.customerId === customerId) ||
          (cust && cName && d.customerName && (
            d.customerName.toLowerCase().includes(cName) ||
            cName.includes(d.customerName.toLowerCase())
          ));
        if (!matchesCust) return false;
        const n = d.itemName.toLowerCase();
        return type === 'td' ? (n.includes('td') || n.includes('tissue')) : (n.includes('fhb') || n.includes('foam'));
      });

      if (targetCustIndex !== -1) {
        const target = dispList[targetCustIndex];
        const unitPrice = target.unitPrice || (type === 'td' ? 2000 : 3000);
        dispList[targetCustIndex] = {
          ...target,
          quantity: newCount,
          totalAmount: newCount * unitPrice,
        };
      } else {
        // If customer doesn't have a specific record yet, create one
        const generalItem = dispList.find((d) => {
          const n = d.itemName.toLowerCase();
          return type === 'td' ? (n.includes('td') || n.includes('tissue')) : (n.includes('fhb') || n.includes('foam'));
        });
        const unitPrice = generalItem?.unitPrice || (type === 'td' ? 2000 : 3000);
        dispList.push({
          id: `disp-${Date.now()}`,
          itemName: type === 'td' ? 'Tissue Dispenser (TD)' : 'Foam Hand Wash Dispenser (FHB)',
          quantity: newCount,
          unitPrice,
          totalAmount: newCount * unitPrice,
          customerId: customerId,
          customerName: cust ? (cust.shopName ? `${cust.name} (${cust.shopName})` : cust.name) : undefined,
          date: new Date().toISOString().split('T')[0],
          createdAt: Date.now(),
        });
      }

      localStorage.setItem(dispStorageKey, JSON.stringify(dispList));
      setDispenserRecords(dispList);
      window.dispatchEvent(new CustomEvent('purit_dispensers_updated', { detail: dispList }));
    } catch (err) {
      console.error('Failed to sync dispenser records:', err);
    }
  };
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [customerForm, setCustomerForm] = useState<Partial<Customer>>(emptyCustomerForm);
  const [balanceCustomer, setBalanceCustomer] = useState<Customer | null>(null);
  const [balanceAction, setBalanceAction] = useState<'collect-payment' | 'add-due' | 'write-off'>('collect-payment');
  const [balanceAmount, setBalanceAmount] = useState<number | ''>('');
  const [balanceMethod, setBalanceMethod] = useState<'cash' | 'bank' | 'cheque'>('cash');
  const [balanceNotes, setBalanceNotes] = useState('');
  const [customerToDelete, setCustomerToDelete] = useState<Customer | null>(null);

  // Customer Ledger Modal states
  const [ledgerCustomer, setLedgerCustomer] = useState<Customer | null>(null);
  const [isLedgerModalOpen, setIsLedgerModalOpen] = useState(false);
  const [ledgerSales, setLedgerSales] = useState<Sale[]>([]);
  const [ledgerPaymentRecords, setLedgerPaymentRecords] = useState<PaymentRecord[]>([]);
  const [itemsMap, setItemsMap] = useState<Map<string, string>>(new Map());

  const openLedgerModal = async (customer: Customer) => {
    if (!currentOrg) return;
    setLedgerCustomer(customer);
    setIsLedgerModalOpen(true);
    try {
      const [salesData, paymentsData, itemsData] = await Promise.all([
        saleService.getSales(currentOrg.id),
        saleService.getCustomerPaymentRecords(currentOrg.id, customer.id),
        inventoryService.getItems(currentOrg.id, { includeDeleted: true }),
      ]);
      setLedgerSales(salesData);
      setLedgerPaymentRecords(paymentsData);
      setItemsMap(new Map(itemsData.map((i) => [i.id, i.name])));
    } catch (err) {
      console.error('Error fetching ledger data:', err);
    }
  };

  const openCreateModal = () => {
    setEditingCustomer(null);
    setCustomerForm(emptyCustomerForm);
    setIsModalOpen(true);
  };

  const openEditModal = (customer: Customer) => {
    setEditingCustomer(customer);
    setCustomerForm({
      name: customer.name,
      shopName: customer.shopName || '',
      phone: customer.phone || '',
      email: customer.email || '',
      address: customer.address || '',
      route: customer.route || '',
      balance: customer.balance || 0,
      gstin: customer.gstin || '',
    });
    setIsModalOpen(true);
  };

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentOrg) return;
    
    setIsSubmitting(true);
    try {
      if (editingCustomer) {
        await saleService.updateCustomer(currentOrg.id, editingCustomer.id, customerForm);
      } else {
        await saleService.createCustomer(currentOrg.id, customerForm);
      }
      setIsModalOpen(false);
      setCustomerForm(emptyCustomerForm);
      setEditingCustomer(null);
      await refreshData();
      success(editingCustomer ? 'Customer updated successfully' : 'Customer created successfully');
    } catch (error) {
      console.error('Error saving customer:', error);
      notifyError(editingCustomer ? 'Failed to update customer' : 'Failed to create customer');
    } finally {
      setIsSubmitting(false);
    }
  };

  const { dueBillsByCustomerId, effectiveDueByCustomerId } = useMemo(() => {
    const billsMap = new Map<string, DueBillSummary[]>();
    const salesByCustomer = new Map<string, Sale[]>();

    (sales || []).forEach((sale) => {
      if (!sale.customerId || sale.status === 'cancelled') return;
      const list = salesByCustomer.get(sale.customerId);
      if (list) {
        list.push(sale);
      } else {
        salesByCustomer.set(sale.customerId, [sale]);
      }

      const breakdown = computeSaleDueBreakdown(sale, productCatalogMap);
      if (!breakdown) return;
      if (breakdown.hadItems && breakdown.nonFoamItems.length === 0) return;
      if (breakdown.otherDueAmount <= 0.001) return;

      const billNumber =
        sale.isGstBill && sale.gstBillNumber
          ? sale.gstBillNumber
          : `#${sale.id.slice(-8).toUpperCase()}`;

      const summary: DueBillSummary = {
        id: sale.id,
        billNumber,
        timestamp: sale.timestamp,
        status: breakdown.adjustedPaidAmount > 0.001 ? 'partial' : 'unpaid',
        totalAmount: breakdown.adjustedTotalAmount,
        paidAmount: breakdown.adjustedPaidAmount,
        dueAmount: breakdown.otherDueAmount,
        items: breakdown.nonFoamItems,
      };

      const existing = billsMap.get(sale.customerId);
      if (existing) {
        existing.push(summary);
      } else {
        billsMap.set(sale.customerId, [summary]);
      }
    });

    billsMap.forEach((list) => {
      list.sort((a, b) => b.timestamp - a.timestamp);
    });

    const paymentsByCustomer = new Map<string, PaymentRecord[]>();
    (payments || []).forEach((payment) => {
      if (payment.entityType !== 'customer' || !payment.entityId) return;
      const list = paymentsByCustomer.get(payment.entityId);
      if (list) {
        list.push(payment);
      } else {
        paymentsByCustomer.set(payment.entityId, [payment]);
      }
    });

    const effectiveDueMap = new Map<string, number>();
    customers.forEach((customer) => {
      const actualBalance = Number(customer.balance) || 0;
      if (actualBalance <= 0.001) {
        effectiveDueMap.set(customer.id, actualBalance);
        return;
      }

      const custSales = salesByCustomer.get(customer.id) || [];
      const custSaleIds = new Set(custSales.map((s) => s.id));
      const custPayments = paymentsByCustomer.get(customer.id) || [];

      type LedgerEvent =
        | { kind: 'charge'; timestamp: number; order: 0; foamDue: number; otherDue: number }
        | { kind: 'payment'; timestamp: number; order: 1; amount: number };

      const events: LedgerEvent[] = [];

      custSales.forEach((sale) => {
        const breakdown = computeSaleDueBreakdown(sale, productCatalogMap);
        if (!breakdown) return;
        events.push({
          kind: 'charge',
          timestamp: Number(sale.timestamp) || 0,
          order: 0,
          foamDue: breakdown.foamDueAmount,
          otherDue: breakdown.otherDueAmount,
        });
      });

      custPayments.forEach((p) => {
        if (p.direction === 'sale_due_added' || p.direction === 'sale_due_updated') {
          return;
        }
        if (
          p.direction === 'payment_received' ||
          p.direction === 'write_off' ||
          p.direction === 'return_refund'
        ) {
          if (p.direction === 'payment_received' && p.referenceId && custSaleIds.has(p.referenceId)) {
            return;
          }
          events.push({
            kind: 'payment',
            timestamp: Number(p.timestamp) || 0,
            order: 1,
            amount: Math.max(0, Number(p.amount) || 0),
          });
          return;
        }
        events.push({
          kind: 'charge',
          timestamp: Number(p.timestamp) || 0,
          order: 0,
          foamDue: 0,
          otherDue: Math.max(0, Number(p.amount) || 0),
        });
      });

      events.sort((a, b) => a.timestamp - b.timestamp || a.order - b.order);

      const openCharges: Array<{ foamDue: number; otherDue: number }> = [];
      events.forEach((event) => {
        if (event.kind === 'charge') {
          openCharges.push({ foamDue: event.foamDue, otherDue: event.otherDue });
          return;
        }
        let remainingPayment = event.amount;
        while (remainingPayment > 0.001 && openCharges.length > 0) {
          const head = openCharges[0];
          const headTotal = head.foamDue + head.otherDue;
          if (headTotal <= 0.001) {
            openCharges.shift();
            continue;
          }
          if (remainingPayment >= headTotal - 0.001) {
            remainingPayment -= headTotal;
            openCharges.shift();
          } else {
            const payRatio = remainingPayment / headTotal;
            head.foamDue = Math.max(0, head.foamDue * (1 - payRatio));
            head.otherDue = Math.max(0, head.otherDue * (1 - payRatio));
            remainingPayment = 0;
          }
        }
      });

      const remainingFoamDue =
        Math.round(openCharges.reduce((sum, charge) => sum + charge.foamDue, 0) * 100) / 100;
      const effectiveDue =
        Math.round(Math.max(0, actualBalance - remainingFoamDue) * 100) / 100;
      effectiveDueMap.set(customer.id, effectiveDue);
    });

    return {
      dueBillsByCustomerId: billsMap,
      effectiveDueByCustomerId: effectiveDueMap,
    };
  }, [customers, sales, payments, productCatalogMap]);

  const customersWithDueCount = useMemo(
    () =>
      customers.filter(
        (c) => (effectiveDueByCustomerId.get(c.id) ?? (c.balance || 0)) > 0.001
      ).length,
    [customers, effectiveDueByCustomerId]
  );

  const filteredCustomers = useMemo(() => {
    const term = searchTerm.toLowerCase().trim();
    const matched = term
      ? customers.filter((c) =>
          (c.name || '').toLowerCase().includes(term) ||
          (c.shopName || '').toLowerCase().includes(term) ||
          (c.phone || '').toLowerCase().includes(term) ||
          (c.gstin || '').toLowerCase().includes(term) ||
          (c.route || '').toLowerCase().includes(term) ||
          (c.email || '').toLowerCase().includes(term) ||
          (c.address || '').toLowerCase().includes(term)
        )
      : customers;

    const newestFirst = sortCustomersNewestFirst(matched, { reverseInput: false });
    const getEffectiveDue = (c: Customer) =>
      effectiveDueByCustomerId.get(c.id) ?? (c.balance || 0);

    if (viewMode === 'highest-due') {
      return newestFirst.slice().sort((a, b) => getEffectiveDue(b) - getEffectiveDue(a));
    }

    if (viewMode === 'all-dues-items') {
      return newestFirst
        .filter((c) => getEffectiveDue(c) > 0.001)
        .sort((a, b) => getEffectiveDue(b) - getEffectiveDue(a));
    }

    return newestFirst;
  }, [customers, searchTerm, viewMode, effectiveDueByCustomerId]);
  const totalAmountToReceive = customers.reduce((sum, customer) => sum + (customer.balance || 0), 0);

  const openBalanceModal = (customer: Customer, action: 'collect-payment' | 'add-due' | 'write-off' = 'collect-payment') => {
    setBalanceCustomer(customer);
    setBalanceAction(action);
    setBalanceAmount('');
    setBalanceMethod('cash');
    setBalanceNotes('');
  };

  const closeBalanceModal = () => {
    setBalanceCustomer(null);
    setBalanceAmount('');
    setBalanceNotes('');
  };

  // Close any customer-scoped modal if that customer was deleted on another device/tab
  useEffect(() => {
    if (loading) return;
    const activeIds = new Set(customers.map((c) => c.id));
    if (customerToDelete && !activeIds.has(customerToDelete.id)) setCustomerToDelete(null);
    if (editingCustomer && !activeIds.has(editingCustomer.id)) {
      setEditingCustomer(null);
      setIsModalOpen(false);
    }
    if (balanceCustomer && !activeIds.has(balanceCustomer.id)) closeBalanceModal();
    if (ledgerCustomer && !activeIds.has(ledgerCustomer.id)) {
      setIsLedgerModalOpen(false);
      setLedgerCustomer(null);
    }
    if (selectedCustomerForReorder && !activeIds.has(selectedCustomerForReorder.id)) {
      setSelectedCustomerForReorder(null);
    }
    if (selectedProductForHistory && !activeIds.has(selectedProductForHistory.customer.id)) {
      setSelectedProductForHistory(null);
    }
  }, [
    customers,
    loading,
    customerToDelete,
    editingCustomer,
    balanceCustomer,
    ledgerCustomer,
    selectedCustomerForReorder,
    selectedProductForHistory,
  ]);

  const handleDeleteCustomer = async (customer: Customer) => {
    if (!currentOrg) return;
    if ((customer.balance || 0) > 0) {
      const msg = 'Clear the pending amount before deleting this customer.';
      notifyError(msg);
      throw new Error(msg);
    }

    setIsSubmitting(true);
    try {
      await saleService.deleteCustomer(currentOrg.id, customer.id);
      if (ledgerCustomer?.id === customer.id) {
        setIsLedgerModalOpen(false);
        setLedgerCustomer(null);
      }
      if (selectedCustomerForReorder?.id === customer.id) {
        setSelectedCustomerForReorder(null);
      }
      if (selectedProductForHistory?.customer.id === customer.id) {
        setSelectedProductForHistory(null);
      }
      await Promise.all([refreshCustomers(), refreshData()]);
      success('Customer deleted successfully');
    } catch (error: any) {
      console.error('Error deleting customer:', error);
      notifyError(error.message || 'Failed to delete customer');
      throw error;
    } finally {
      setIsSubmitting(false);
    }
  };

  const nextBalance = balanceCustomer
    ? balanceAction === 'add-due'
      ? balanceCustomer.balance + (typeof balanceAmount === 'number' ? balanceAmount : 0)
      : balanceCustomer.balance - (typeof balanceAmount === 'number' ? balanceAmount : 0)
    : 0;

  const handleSaveBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentOrg || !user || !balanceCustomer) return;

    setIsSubmitting(true);
    try {
      await saleService.createCustomerBalanceTransaction(currentOrg.id, user.uid, {
        customerId: balanceCustomer.id,
        amount: typeof balanceAmount === 'number' ? balanceAmount : 0,
        action: balanceAction,
        paymentMethod: balanceMethod,
        notes: balanceNotes,
      });
      closeBalanceModal();
      await refreshData();
      success(
        balanceAction === 'add-due'
          ? 'Customer due increased successfully'
          : balanceAction === 'write-off'
            ? 'Customer balance reduced successfully'
            : 'Payment collected successfully'
      );
    } catch (error: any) {
      console.error('Error updating customer balance:', error);
      notifyError(error.message || 'Failed to update customer balance');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) return <div className="p-8 text-center">Loading customers...</div>;

  return (
    <div className="space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-zinc-900">Customers</h2>
          <p className="text-sm text-zinc-500">Manage your customer database and credit balances.</p>
        </div>
        <div className="flex items-center gap-2.5">
          <Link
            to="/reorder"
            className="flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 transition-all shadow-2xs"
            title="Open Shop Reorder Hub"
          >
            <Repeat className="w-3.5 h-3.5 text-orange-600" />
            <span>Reorder Hub</span>
          </Link>
          <button 
            onClick={openCreateModal}
            className="flex items-center justify-center gap-2 px-4 py-2 bg-orange-500 text-white rounded-xl font-medium shadow-lg shadow-orange-100 hover:bg-orange-600 transition-all text-sm"
          >
            <Plus className="w-4 h-4" />
            Add Customer
          </button>
        </div>
      </header>

      <div className="space-y-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
          <input 
            type="text" 
            placeholder="Search by name, shop, or phone..." 
            className="w-full pl-10 pr-4 py-2.5 bg-white border border-zinc-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 transition-all"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        <div
          className="flex flex-wrap items-center gap-2"
          role="tablist"
          aria-label="Customer sorting and due filters"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'all'}
            onClick={() => setViewMode('all')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs sm:text-sm font-semibold border transition-all cursor-pointer ${
              viewMode === 'all'
                ? 'bg-orange-500 text-white border-orange-500 shadow-sm shadow-orange-200/70'
                : 'bg-white text-zinc-700 border-zinc-200 hover:border-orange-300 hover:bg-orange-50/70 hover:text-orange-700'
            }`}
          >
            <Users className="w-3.5 h-3.5 shrink-0" />
            <span>All Customers</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none ${
                viewMode === 'all' ? 'bg-white/20 text-white' : 'bg-zinc-100 text-zinc-600'
              }`}
            >
              {customers.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'highest-due'}
            onClick={() => setViewMode('highest-due')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs sm:text-sm font-semibold border transition-all cursor-pointer ${
              viewMode === 'highest-due'
                ? 'bg-orange-500 text-white border-orange-500 shadow-sm shadow-orange-200/70'
                : 'bg-white text-zinc-700 border-zinc-200 hover:border-orange-300 hover:bg-orange-50/70 hover:text-orange-700'
            }`}
          >
            <ArrowDownWideNarrow className="w-3.5 h-3.5 shrink-0" />
            <span>Highest Due First</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'all-dues-items'}
            onClick={() => setViewMode('all-dues-items')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs sm:text-sm font-semibold border transition-all cursor-pointer ${
              viewMode === 'all-dues-items'
                ? 'bg-orange-500 text-white border-orange-500 shadow-sm shadow-orange-200/70'
                : 'bg-white text-zinc-700 border-zinc-200 hover:border-orange-300 hover:bg-orange-50/70 hover:text-orange-700'
            }`}
          >
            <Receipt className="w-3.5 h-3.5 shrink-0" />
            <span>All Dues &amp; Every Due Item</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none ${
                viewMode === 'all-dues-items'
                  ? 'bg-white/20 text-white'
                  : 'bg-orange-50 text-orange-700 border border-orange-200/70'
              }`}
            >
              {customersWithDueCount}
            </span>
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-orange-200 bg-gradient-to-br from-orange-50 via-white to-green-50 p-5 shadow-sm">
        <p className="text-xs font-mono uppercase tracking-wider text-zinc-400">Total Amount to Receive</p>
        <p className="mt-2 text-3xl font-bold text-orange-600">
          {formatCurrency(totalAmountToReceive, currentOrg?.settings.currency)}
        </p>
        <p className="mt-2 text-sm text-zinc-500">Pending amount from all customers</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-6">
        {filteredCustomers.length === 0 ? (
          <div className="col-span-full py-12 text-center text-zinc-500 bg-white border border-zinc-200 rounded-2xl">
            {viewMode === 'all-dues-items'
              ? customersWithDueCount === 0
                ? 'No customers currently have an outstanding due.'
                : 'No customers with dues match your search.'
              : 'No customers found.'}
          </div>
        ) : (
          filteredCustomers.map((customer) => {
            const custSales = sales?.filter((s) => s.customerId === customer.id) || [];
            const custPayments = (payments || []).filter((p) => p.entityType === 'customer' && p.entityId === customer.id);
            const repurchaseSummary = calculateRepurchasePredictions(custSales, productCatalogMap, customer.id);
            const realTotalSales = custSales.reduce((sum, s) => sum + (s.totalAmount || 0), 0);
            const upfrontCollected = custSales.reduce((sum, s) => sum + (s.paidAmount || 0), 0);
            const manualCollected = custPayments
              .filter((p) => p.direction === 'payment_received')
              .reduce((sum, p) => sum + (p.amount || 0), 0);
            const actualDueVal = customer.balance || 0;
            const isDueFilteredMode = viewMode === 'highest-due' || viewMode === 'all-dues-items';
            const dueVal = isDueFilteredMode
              ? (effectiveDueByCustomerId.get(customer.id) ?? actualDueVal)
              : actualDueVal;

            const totalSalesVal = realTotalSales;
            const collectedVal = Math.max(upfrontCollected + manualCollected, Math.max(0, totalSalesVal - actualDueVal));

            // Find all dispenser records assigned to this customer in Dispensers inventory
            const custDispensers = dispenserRecords.filter((d) => {
              if (d.customerId && d.customerId === customer.id) return true;
              if (!d.customerName) return false;
              const target = d.customerName.toLowerCase().trim();
              const cName = (customer.name || '').toLowerCase().trim();
              const sName = (customer.shopName || '').toLowerCase().trim();
              return (
                (cName && (target === cName || cName.includes(target) || target.includes(cName))) ||
                (sName && (target === sName || sName.includes(target) || target.includes(sName)))
              );
            });

            // Find specific TD / FHB records for this customer
            const custTdRecord = custDispensers.find((d) => {
              const n = d.itemName.toLowerCase();
              return n.includes('td') || n.includes('tissue');
            });
            const custFhbRecord = custDispensers.find((d) => {
              const n = d.itemName.toLowerCase();
              return n.includes('fhb') || n.includes('foam');
            });

            // General TD / FHB unit prices from dispenser catalog
            const generalTdRecord = dispenserRecords.find((d) => {
              const n = d.itemName.toLowerCase();
              return n.includes('td') || n.includes('tissue');
            });
            const generalFhbRecord = dispenserRecords.find((d) => {
              const n = d.itemName.toLowerCase();
              return n.includes('fhb') || n.includes('foam');
            });

            const tdUnitPrice = custTdRecord?.unitPrice ?? generalTdRecord?.unitPrice ?? 2000;
            const fhbUnitPrice = custFhbRecord?.unitPrice ?? generalFhbRecord?.unitPrice ?? 3000;

            const isKattan = customer.name?.toLowerCase().includes('kattan') || customer.shopName?.toLowerCase().includes('kattan');
            const savedDispensers = dispensers[customer.id];

            // Counts: prioritize card state if manually clicked, otherwise assigned dispenser quantity, otherwise default
            const tdCount = savedDispensers?.td !== undefined
              ? savedDispensers.td
              : (custTdRecord?.quantity ?? (isKattan ? 3 : 0));

            const fhbCount = savedDispensers?.fhb !== undefined
              ? savedDispensers.fhb
              : (custFhbRecord?.quantity ?? (isKattan ? 2 : 0));

            // Any other dispenser items assigned to this customer
            const otherDispensersCost = custDispensers
              .filter((d) => d.id !== custTdRecord?.id && d.id !== custFhbRecord?.id)
              .reduce((sum, d) => sum + (d.totalAmount ?? ((d.quantity || 0) * (d.unitPrice || 0))), 0);

            // Compute exact dispenser cost using customer records or units * price
            const tdCost = custTdRecord && custTdRecord.quantity === tdCount
              ? custTdRecord.totalAmount
              : tdCount * tdUnitPrice;

            const fhbCost = custFhbRecord && custFhbRecord.quantity === fhbCount
              ? custFhbRecord.totalAmount
              : fhbCount * fhbUnitPrice;

            const dispenserCostVal = Math.round((tdCost + fhbCost + otherDispensersCost) * 100) / 100;

            let profitVal = 0;
            custSales.forEach((s) => {
              (s.items || []).forEach((line) => {
                const product = productCatalogMap.get(line.itemId);
                const cost = (product?.basePrice ?? 0) * (line.quantity || 0);
                const rev = (line.unitPrice ?? 0) * (line.quantity || 0);
                profitVal += (rev - cost);
              });
            });
            profitVal = Math.round(profitVal * 100) / 100;

            const netProfitVal = Math.round((profitVal - dispenserCostVal) * 100) / 100;

            const formatStat = (amount: number) =>
              formatStatCurrency(amount, currentOrg?.settings.currency);

            const customerDueBills =
              viewMode === 'all-dues-items' ? (dueBillsByCustomerId.get(customer.id) || []) : [];
            const totalDueItemCount = customerDueBills.reduce((sum, bill) => sum + bill.items.length, 0);
            const totalDueQty = customerDueBills.reduce(
              (sum, bill) => sum + bill.items.reduce((itemSum, item) => itemSum + item.quantity, 0),
              0
            );
            const totalBillsDueAmount = customerDueBills.reduce((sum, bill) => sum + bill.dueAmount, 0);

            return (
              <div
                key={customer.id}
                onClick={() => navigate(`/customers/${customer.id}`)}
                className="bg-white border border-zinc-200/90 rounded-[28px] p-4 sm:p-6 shadow-sm hover:shadow-md hover:border-orange-300 transition-all flex flex-col gap-4 group cursor-pointer relative"
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    navigate(`/customers/${customer.id}`);
                  }
                }}
              >
                {/* Header */}
                <div className="flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="w-10 h-10 rounded-full bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-500 shrink-0 shadow-2xs mt-0.5">
                        <User className="w-5 h-5 stroke-[2]" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="text-xl font-bold text-zinc-900 tracking-tight leading-snug break-words group-hover:text-orange-600 transition-colors">
                          {customer.name || customer.shopName || 'Unnamed Customer'}
                        </h3>
                        <p className="text-sm text-zinc-400 font-medium mt-0.5 truncate">
                          {customer.shopName || 'No Shop Name'}
                        </p>
                        {repurchaseSummary.overdueCount > 0 ? (
                          <div className="mt-1">
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 bg-rose-50 border border-rose-200/80 px-2 py-0.5 rounded-full">
                              <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                              <span>{repurchaseSummary.overdueCount} Reorder{repurchaseSummary.overdueCount === 1 ? '' : 's'} Overdue</span>
                            </span>
                          </div>
                        ) : repurchaseSummary.dueTodayCount > 0 ? (
                          <div className="mt-1">
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-200/80 px-2 py-0.5 rounded-full">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                              <span>{repurchaseSummary.dueTodayCount} Reorder Due Today</span>
                            </span>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="relative customer-actions-menu shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveMenuId(activeMenuId === customer.id ? null : customer.id);
                        }}
                        className="w-8 h-8 rounded-xl text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 flex items-center justify-center transition-colors"
                        title="Customer options"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>

                      <AnimatePresence>
                        {activeMenuId === customer.id && (
                          <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: -4 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: -4 }}
                            className="absolute right-0 top-full mt-1.5 z-30 w-32 rounded-2xl border border-zinc-200/90 bg-white p-1.5 shadow-xl"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveMenuId(null);
                                openEditModal(customer);
                              }}
                              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-semibold text-zinc-700 hover:bg-zinc-100 transition-colors"
                            >
                              <Pencil className="w-3.5 h-3.5 text-zinc-500" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveMenuId(null);
                                setCustomerToDelete(customer);
                              }}
                              disabled={customer.balance > 0 || isSubmitting}
                              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                              title={customer.balance > 0 ? 'Pending amount must be zero to delete' : 'Delete customer'}
                            >
                              <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                              <span>Delete</span>
                            </button>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>

                  {/* Next Reorder Prediction Section */}
                  {repurchaseSummary.predictions.length === 0 ? (
                    <div className="rounded-2xl border border-zinc-100 bg-zinc-50/70 px-3 py-2 text-xs flex items-center justify-between">
                      <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[10px] text-zinc-400">
                        <RotateCcw className="w-3 h-3 text-zinc-400" />
                        <span>Next Reorder Prediction</span>
                      </div>
                      <span className="text-[11px] font-medium text-zinc-400">Insufficient History</span>
                    </div>
                  ) : (
                    <div
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedCustomerForReorder(customer);
                      }}
                      className="rounded-2xl border border-zinc-200/90 bg-zinc-50/70 p-2.5 sm:p-3 space-y-2 cursor-pointer hover:border-orange-300 hover:bg-orange-50/20 transition-all group/pred"
                      title="Click to pop up full customer reorder timelines & purchase history"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <RotateCcw className="w-3.5 h-3.5 text-orange-500 group-hover/pred:rotate-180 transition-transform duration-300" />
                          <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 group-hover/pred:text-orange-600 transition-colors">
                            Next Reorder Prediction
                          </span>
                        </div>
                        <div className="flex items-center gap-1 text-[10px] font-bold text-orange-600">
                          <span>
                            {repurchaseSummary.predictions.length} product{repurchaseSummary.predictions.length === 1 ? '' : 's'}
                          </span>
                          <span className="text-zinc-400 group-hover/pred:text-orange-500 text-xs font-mono">↗</span>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        {(expandedPredCards[customer.id]
                          ? repurchaseSummary.predictions
                          : repurchaseSummary.predictions.slice(0, 2)
                        ).map((pred) => (
                          <div
                            key={pred.itemId}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedProductForHistory({
                                customer,
                                prediction: pred,
                              });
                            }}
                            className="flex items-center justify-between gap-2 p-1.5 sm:p-2 rounded-xl bg-white border border-zinc-200/70 hover:border-orange-300 hover:bg-orange-50/20 transition-all cursor-pointer group/item"
                            title="Click to view complete purchase history & intervals"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-xs text-zinc-800 group-hover/item:text-orange-600 transition-colors truncate" title={pred.itemName}>
                                  {pred.itemName}
                                </span>
                                <span className="text-[9px] font-semibold px-1.5 py-0.2 rounded bg-zinc-100 text-zinc-600 shrink-0">
                                  {pred.unit}
                                </span>
                              </div>
                              <div className="text-[10px] text-zinc-400 flex items-center gap-1 mt-0.5">
                                <span>Next:</span>
                                <strong className="text-zinc-600 font-semibold">
                                  {pred.predictedNextPurchaseDate
                                    ? format(new Date(pred.predictedNextPurchaseDate), 'dd MMM yyyy')
                                    : 'Insufficient History'}
                                </strong>
                              </div>
                            </div>

                            {/* Status Badge */}
                            <div className="shrink-0">
                              {pred.status === 'overdue' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-rose-50 text-rose-700 border border-rose-200">
                                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                                  <span>{pred.overdueDays}d Overdue</span>
                                </span>
                              ) : pred.status === 'due_today' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-amber-50 text-amber-800 border border-amber-200">
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                                  <span>Due Today</span>
                                </span>
                              ) : pred.status === 'upcoming' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                  <span>In {pred.daysRemaining}d</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-medium bg-zinc-100 text-zinc-500">
                                  <span>Insufficient History</span>
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>

                      {repurchaseSummary.predictions.length > 2 && (
                        <div className="pt-0.5 flex justify-end">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedPredCards((prev) => ({
                                ...prev,
                                [customer.id]: !prev[customer.id],
                              }));
                            }}
                            className="text-[10px] font-bold text-orange-600 hover:text-orange-700 hover:underline flex items-center gap-0.5"
                          >
                            <span>
                              {expandedPredCards[customer.id]
                                ? 'Show less'
                                : `+${repurchaseSummary.predictions.length - 2} more product${repurchaseSummary.predictions.length - 2 === 1 ? '' : 's'}`}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Balance Bar */}
                  <div className={`flex items-center justify-between px-3.5 py-2 rounded-2xl border ${
                    dueVal > 0
                      ? 'bg-rose-50/40 border-rose-100/70'
                      : 'bg-zinc-50/80 border-zinc-100'
                  }`}>
                    <span className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">BALANCE</span>
                    <span className={`text-base sm:text-lg font-bold tracking-tight ${dueVal > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                      {formatStatCurrency(dueVal, currentOrg?.settings.currency)}
                    </span>
                  </div>

                  {/* All Dues & Every Due Item Section */}
                  {viewMode === 'all-dues-items' && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-3 sm:p-3.5 space-y-2.5 cursor-default"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Receipt className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                            Due Bills &amp; Every Due Item
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                          <span className="px-2 py-0.5 rounded-full bg-white border border-emerald-200 text-emerald-700">
                            {customerDueBills.length} {customerDueBills.length === 1 ? 'Bill' : 'Bills'}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-white border border-emerald-200 text-emerald-700">
                            {totalDueItemCount} {totalDueItemCount === 1 ? 'Item' : 'Items'} · Qty {totalDueQty}
                          </span>
                        </div>
                      </div>

                      {customerDueBills.length === 0 ? (
                        <div className="rounded-xl border border-emerald-100 bg-white px-3 py-2.5 text-xs text-zinc-600">
                          No unpaid or partially paid sale bills found. Outstanding balance of{' '}
                          <span className="font-bold text-rose-600">
                            {formatCurrency(dueVal, currentOrg?.settings.currency)}
                          </span>{' '}
                          is from manual balance adjustments.
                        </div>
                      ) : (
                        <>
                          {Math.abs(totalBillsDueAmount - dueVal) > 0.5 && (
                            <div className="rounded-xl border border-amber-200/80 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-900 flex flex-wrap items-center justify-between gap-1">
                              <span>Bills Due Total: <strong>{formatCurrency(totalBillsDueAmount, currentOrg?.settings.currency)}</strong></span>
                              <span>Net Balance: <strong>{formatCurrency(dueVal, currentOrg?.settings.currency)}</strong></span>
                            </div>
                          )}

                          <div className="space-y-2.5">
                            {customerDueBills.map((bill) => (
                              <div
                                key={bill.id}
                                className="rounded-xl border border-emerald-200/80 bg-white overflow-hidden shadow-2xs"
                              >
                                {/* Bill Header */}
                                <div className="bg-emerald-50/70 px-3 py-2 border-b border-emerald-100 flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                    <Link
                                      to={`/sales/${bill.id}/invoice`}
                                      onClick={(e) => e.stopPropagation()}
                                      className="inline-flex items-center gap-1 text-xs font-bold font-mono text-emerald-800 hover:text-emerald-950 hover:underline"
                                      title="Open invoice"
                                    >
                                      <span>{bill.billNumber}</span>
                                      <ExternalLink className="w-3 h-3 shrink-0" />
                                    </Link>
                                    <span className="text-[11px] text-zinc-500 font-medium">
                                      {format(new Date(bill.timestamp), 'dd MMM yyyy')}
                                    </span>
                                    <span
                                      className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold border ${
                                        bill.status === 'partial'
                                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                                          : 'bg-rose-50 text-rose-700 border-rose-200'
                                      }`}
                                    >
                                      {bill.status === 'partial' ? 'Partial' : 'Unpaid'}
                                    </span>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]">
                                    <span className="text-zinc-500">
                                      Total: <strong className="text-zinc-800 font-mono">{formatCurrency(bill.totalAmount, currentOrg?.settings.currency)}</strong>
                                    </span>
                                    {bill.paidAmount > 0 && (
                                      <span className="text-emerald-700">
                                        Paid: <strong className="font-mono">{formatCurrency(bill.paidAmount, currentOrg?.settings.currency)}</strong>
                                      </span>
                                    )}
                                    <span className="text-rose-600 font-bold">
                                      Due: <span className="font-mono">{formatCurrency(bill.dueAmount, currentOrg?.settings.currency)}</span>
                                    </span>
                                  </div>
                                </div>

                                {/* Every Item in this Due Bill (untruncated) */}
                                {bill.items.length === 0 ? (
                                  <div className="px-3 py-2 text-xs text-zinc-400">
                                    No line items recorded on this bill.
                                  </div>
                                ) : (
                                  <div className="divide-y divide-zinc-100">
                                    {bill.items.map((item, idx) => (
                                      <div
                                        key={`${bill.id}-${item.itemId}-${idx}`}
                                        className="px-3 py-2 flex items-start justify-between gap-2.5"
                                      >
                                        <div className="min-w-0 flex-1">
                                          <p className="text-xs font-semibold text-zinc-900 break-words leading-snug">
                                            {item.itemName}
                                          </p>
                                          <p className="text-[11px] text-zinc-500 mt-0.5">
                                            Rate: {formatCurrency(item.unitPrice, currentOrg?.settings.currency)}
                                            {item.unit ? ` / ${item.unit}` : ''}
                                          </p>
                                        </div>
                                        <div className="shrink-0 text-right flex flex-col items-end gap-0.5">
                                          <span className="inline-flex items-center px-2 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200/70 text-[11px] font-bold text-emerald-800">
                                            Qty: {item.quantity}{item.unit ? ` ${item.unit}` : ''}
                                          </span>
                                          <span className="text-xs font-bold font-mono text-zinc-800">
                                            {formatCurrency(item.subtotal, currentOrg?.settings.currency)}
                                          </span>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Dispensers row */}
                <div className="grid grid-cols-2 gap-3.5">
                  {/* TD - Tissue Dispensers */}
                  <div className="bg-[#f0f6ff] border border-blue-100/90 rounded-3xl p-4 sm:p-4.5 min-h-[108px] flex flex-col justify-between shadow-2xs hover:border-blue-200 transition-all">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-10 h-10 rounded-2xl bg-white border border-blue-100 flex items-center justify-center text-blue-600 shadow-2xs shrink-0">
                        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <ellipse cx="7.5" cy="12" rx="4" ry="7.5" />
                          <ellipse cx="7.5" cy="12" rx="1.5" ry="3" />
                          <path d="M 7.5 4.5 H 16.5 C 18.7 4.5 20.5 6.3 20.5 8.5 V 17.5 L 18.5 19.5 L 16.5 17.5 L 14.5 19.5 L 12.5 17.5 L 10.5 19.5 L 8.5 17.5 V 10.5" />
                        </svg>
                      </div>
                      <span className="text-sm font-black text-blue-600 tracking-tight">
                        TD
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 mt-2 pt-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateDispenser(customer.id, 'td', -1);
                        }}
                        disabled={tdCount <= 0}
                        className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-blue-100/80 hover:bg-blue-200 text-blue-600 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center text-sm sm:text-base font-bold transition-all shadow-2xs shrink-0"
                        title="Decrease Tissue Dispenser"
                      >
                        -
                      </button>
                      <span className="text-2xl sm:text-3xl font-black text-zinc-900 leading-none">
                        {tdCount}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateDispenser(customer.id, 'td', 1);
                        }}
                        className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-blue-100/80 hover:bg-blue-200 text-blue-600 flex items-center justify-center text-sm sm:text-base font-bold transition-all shadow-2xs shrink-0"
                        title="Add Tissue Dispenser"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {/* FHB - Foam Hand Wash Dispensers */}
                  <div className="bg-[#f0fbf4] border border-emerald-100/90 rounded-3xl p-4 sm:p-4.5 min-h-[108px] flex flex-col justify-between shadow-2xs hover:border-emerald-200 transition-all">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-10 h-10 rounded-2xl bg-white border border-emerald-100 flex items-center justify-center text-emerald-600 shadow-2xs shrink-0">
                        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M10 3h4" />
                          <path d="M12 3v4" />
                          <path d="M8 7h8a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V9a2 2 0 0 1 2-2Z" />
                          <path d="M9 13a3 3 0 0 0 6 0" />
                        </svg>
                      </div>
                      <span className="text-sm font-black text-emerald-600 tracking-tight">
                        FHB
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 mt-2 pt-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateDispenser(customer.id, 'fhb', -1);
                        }}
                        disabled={fhbCount <= 0}
                        className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-emerald-100/80 hover:bg-emerald-200 text-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center text-sm sm:text-base font-bold transition-all shadow-2xs shrink-0"
                        title="Decrease Foam Hand Wash Dispenser"
                      >
                        -
                      </button>
                      <span className="text-2xl sm:text-3xl font-black text-zinc-900 leading-none">
                        {fhbCount}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateDispenser(customer.id, 'fhb', 1);
                        }}
                        className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-emerald-100/80 hover:bg-emerald-200 text-emerald-600 flex items-center justify-center text-sm sm:text-base font-bold transition-all shadow-2xs shrink-0"
                        title="Add Foam Hand Wash Dispenser"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>

                {/* Financial metrics row */}
                <div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-3">
                    {/* Total Sales */}
                    <div className="col-span-2 sm:col-span-1 bg-white border border-zinc-200/90 rounded-2xl p-2 sm:px-3 sm:py-3 min-h-[52px] sm:min-h-[88px] flex flex-row sm:flex-col justify-between items-center sm:items-start min-w-0 shadow-2xs hover:border-blue-200 transition-colors">
                      <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                        <div className="w-4 h-4 rounded-[5px] bg-blue-50 text-blue-500 flex items-center justify-center shrink-0">
                          <ShoppingCart className="w-3 h-3" />
                        </div>
                        <span className="text-[9px] min-[380px]:text-[10px] leading-tight font-medium text-slate-600 whitespace-nowrap">
                          Total Sales
                        </span>
                      </div>
                      <div
                        title={formatStat(totalSalesVal)}
                        className="sm:mt-2 text-[11px] min-[380px]:text-xs sm:text-sm font-bold text-zinc-900 tracking-tight font-mono whitespace-nowrap"
                      >
                        {formatStat(totalSalesVal)}
                      </div>
                    </div>

                    {/* Collected */}
                    <div className="col-span-1 bg-white border border-zinc-200/90 rounded-2xl p-2 sm:px-3 sm:py-3 min-h-[74px] sm:min-h-[88px] flex flex-col justify-between min-w-0 shadow-2xs hover:border-emerald-200 transition-colors">
                      <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                        <div className="w-4 h-4 rounded-[5px] bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                          <Coins className="w-3 h-3" />
                        </div>
                        <span className="text-[9px] min-[380px]:text-[10px] leading-tight font-medium text-slate-600 whitespace-nowrap">
                          Collected
                        </span>
                      </div>
                      <div
                        title={formatStat(collectedVal)}
                        className="mt-1.5 sm:mt-2 text-[11px] min-[380px]:text-xs sm:text-sm font-bold text-emerald-600 tracking-tight font-mono whitespace-nowrap"
                      >
                        {formatStat(collectedVal)}
                      </div>
                    </div>

                    {/* Due */}
                    <div className="col-span-1 bg-white border border-zinc-200/90 rounded-2xl p-2 sm:px-3 sm:py-3 min-h-[74px] sm:min-h-[88px] flex flex-col justify-between min-w-0 shadow-2xs hover:border-rose-200 transition-colors">
                      <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                        <div className="w-4 h-4 rounded-[5px] bg-rose-50 text-rose-500 flex items-center justify-center shrink-0">
                          <Clock className="w-3 h-3" />
                        </div>
                        <span className="text-[9px] min-[380px]:text-[10px] leading-tight font-medium text-slate-600 whitespace-nowrap">
                          Due
                        </span>
                      </div>
                      <div
                        title={formatStat(dueVal)}
                        className="mt-1.5 sm:mt-2 text-[11px] min-[380px]:text-xs sm:text-sm font-bold text-rose-600 tracking-tight font-mono whitespace-nowrap"
                      >
                        {formatStat(dueVal)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* STATUS Panel */}
                <div className="bg-[#f4faf6] border border-emerald-100/80 rounded-2xl px-3 py-3 sm:p-3.5 space-y-2">
                  <span className="text-[10px] font-bold tracking-wider text-zinc-400 uppercase block">STATUS</span>
                  <div className="grid grid-cols-3 gap-2 items-start">
                    {/* Profit */}
                    <div className="flex flex-col items-start min-w-0">
                      <div className="min-h-[28px] sm:min-h-[32px] flex flex-col justify-start items-start w-full">
                        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                          <div className="w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-full bg-emerald-100/80 text-emerald-700 flex items-center justify-center shrink-0">
                            <CircleDollarSign className="w-2 sm:w-2.5 h-2 sm:h-2.5" />
                          </div>
                          <p className="text-[10px] min-[360px]:text-[11px] text-zinc-500 font-medium leading-tight whitespace-nowrap">
                            Profit
                          </p>
                        </div>
                      </div>
                      <p
                        title={formatStat(profitVal)}
                        className="text-xs min-[360px]:text-sm sm:text-base font-bold text-zinc-900 tracking-tight mt-1 whitespace-nowrap"
                      >
                        {formatStat(profitVal)}
                      </p>
                    </div>

                    {/* Dispenser Cost */}
                    <div className="flex flex-col items-start min-w-0">
                      <div className="min-h-[28px] sm:min-h-[32px] flex flex-col justify-start items-start w-full">
                        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                          <div className="w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-full bg-zinc-200/80 text-zinc-600 flex items-center justify-center shrink-0">
                            <CreditCard className="w-2 sm:w-2.5 h-2 sm:h-2.5" />
                          </div>
                          <p className="text-[10px] min-[360px]:text-[11px] text-zinc-500 font-medium leading-tight">
                            Dispenser Cost
                          </p>
                        </div>
                      </div>
                      <p
                        title={dispenserCostVal > 0 ? `-${formatStat(dispenserCostVal)}` : formatStat(0)}
                        className="text-xs min-[360px]:text-sm sm:text-base font-bold text-zinc-900 tracking-tight mt-1 whitespace-nowrap"
                      >
                        {dispenserCostVal > 0 ? `-${formatStat(dispenserCostVal)}` : formatStat(0)}
                      </p>
                    </div>

                    {/* Net Status */}
                    <div className="text-right flex flex-col items-end min-w-0">
                      <div className="min-h-[28px] sm:min-h-[32px] flex flex-col justify-start items-end text-right w-full">
                        <div className="flex items-center justify-end gap-1 sm:gap-1.5 min-w-0">
                          <div
                            className={`w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-full flex items-center justify-center shrink-0 ${
                              netProfitVal >= 0 ? 'bg-emerald-100/80 text-emerald-700' : 'bg-rose-100/80 text-rose-700'
                            }`}
                          >
                            <BarChart2 className="w-2 sm:w-2.5 h-2 sm:h-2.5" />
                          </div>
                          <p className="text-[10px] min-[360px]:text-[11px] text-zinc-500 font-medium leading-tight whitespace-nowrap">
                            Net Status
                          </p>
                        </div>
                        <p
                          className={`text-[9px] min-[360px]:text-[10px] font-semibold ${
                            netProfitVal >= 0 ? 'text-emerald-600' : 'text-rose-600'
                          } leading-tight mt-0.5 whitespace-nowrap`}
                        >
                          {netProfitVal >= 0 ? 'Net Profit' : 'Net Loss'}
                        </p>
                      </div>
                      <p
                        title={formatStat(netProfitVal)}
                        className={`text-xs min-[360px]:text-sm sm:text-base font-bold ${
                          netProfitVal >= 0 ? 'text-emerald-600' : 'text-rose-600'
                        } tracking-tight mt-1 whitespace-nowrap text-right`}
                      >
                        {formatStat(netProfitVal)}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Action buttons */}
                <div className="space-y-2 pt-1">
                  {/* Records: Balance History & Customer Ledger */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <Link
                      to={`/customers/${customer.id}`}
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-50 px-3 py-2.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 transition-colors text-center"
                    >
                      <FileText className="w-3.5 h-3.5 shrink-0" />
                      <span>Balance History / Ledger</span>
                    </Link>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openLedgerModal(customer);
                      }}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-purple-50 px-3 py-2.5 text-xs font-semibold text-purple-700 hover:bg-purple-100 transition-colors text-center"
                    >
                      <BookOpen className="w-3.5 h-3.5 shrink-0" />
                      <span>Customer Ledger</span>
                    </button>
                  </div>

                  {/* Primary Action: Collect Payment */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openBalanceModal(customer, 'collect-payment');
                    }}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/60 px-4 py-2.5 text-xs sm:text-sm font-semibold text-emerald-700 transition-colors"
                  >
                    <HandCoins className="w-4 h-4 shrink-0 text-emerald-600" />
                    <span>Collect Payment</span>
                  </button>

                  {/* Balance adjustments: Add Due & Reduce Balance */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openBalanceModal(customer, 'add-due');
                      }}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-50/90 px-3 py-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 transition-colors"
                    >
                      <Wallet className="w-3.5 h-3.5 shrink-0" />
                      <span>Add Due</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openBalanceModal(customer, 'write-off');
                      }}
                      disabled={customer.balance <= 0}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-100 px-3 py-2.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-200 disabled:opacity-50 transition-colors"
                    >
                      <MinusCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Reduce Balance</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <AnimatePresence>
        {balanceCustomer && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={closeBalanceModal}
              className="absolute inset-0 bg-zinc-900/40 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-lg overflow-hidden rounded-3xl bg-white shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-zinc-100 p-6">
                <div>
                  <h3 className="text-xl font-bold text-zinc-900">Manage Customer Balance</h3>
                  <p className="text-sm text-zinc-500">{balanceCustomer.name}</p>
                </div>
                <button onClick={closeBalanceModal} className="p-2 hover:bg-zinc-100 rounded-full transition-colors">
                  <X className="w-5 h-5 text-zinc-400" />
                </button>
              </div>

              <form onSubmit={handleSaveBalance} className="space-y-4 p-6">
                <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-zinc-500">Current Balance</span>
                    <span className={`font-bold ${balanceCustomer.balance > 0 ? 'text-red-600' : 'text-green-600'}`}>
                      {formatCurrency(balanceCustomer.balance, currentOrg?.settings.currency)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-sm">
                    <span className="text-zinc-500">Balance After Action</span>
                    <span className={`font-bold ${nextBalance > 0 ? 'text-red-600' : 'text-green-600'}`}>
                      {formatCurrency(nextBalance, currentOrg?.settings.currency)}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-400 uppercase mb-2">Action</label>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setBalanceAction('collect-payment')}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold ${balanceAction === 'collect-payment' ? 'border-green-500 bg-green-50 text-green-700' : 'border-zinc-200 text-zinc-600'}`}
                    >
                      Collect
                    </button>
                    <button
                      type="button"
                      onClick={() => setBalanceAction('add-due')}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold ${balanceAction === 'add-due' ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-zinc-200 text-zinc-600'}`}
                    >
                      Add Due
                    </button>
                    <button
                      type="button"
                      onClick={() => setBalanceAction('write-off')}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold ${balanceAction === 'write-off' ? 'border-zinc-900 bg-zinc-100 text-zinc-900' : 'border-zinc-200 text-zinc-600'}`}
                    >
                      Reduce
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Amount</label>
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={formatNumericInput(typeof balanceAmount === 'number' ? balanceAmount : undefined)}
                    onChange={(e) => setBalanceAmount(parseNumericInput(e.target.value) ?? '')}
                    placeholder="0"
                    className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Method</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['cash', 'bank', 'cheque'] as const).map((method) => (
                      <button
                        key={method}
                        type="button"
                        onClick={() => setBalanceMethod(method)}
                        className={`rounded-xl border px-3 py-2 text-xs font-semibold uppercase ${balanceMethod === method ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-zinc-200 text-zinc-600'}`}
                      >
                        {method}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Notes</label>
                  <textarea
                    value={balanceNotes}
                    onChange={(e) => setBalanceNotes(e.target.value)}
                    className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500 h-24 resize-none"
                    placeholder="Reason, receipt reference, or adjustment details"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting || (typeof balanceAmount !== 'number' || balanceAmount <= 0)}
                  className="w-full py-3 bg-orange-500 text-white rounded-xl font-bold shadow-lg shadow-orange-100 hover:bg-orange-600 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {isSubmitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Wallet className="w-5 h-5" />}
                  Save Balance Action
                </button>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsModalOpen(false)}
              className="absolute inset-0 bg-zinc-900/40 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl overflow-hidden"
            >
              <div className="p-6 border-b border-zinc-100 flex items-center justify-between">
                <h3 className="text-xl font-bold text-zinc-900">{editingCustomer ? 'Edit Customer' : 'Add New Customer'}</h3>
                <button onClick={() => setIsModalOpen(false)} className="p-2 hover:bg-zinc-100 rounded-full transition-colors">
                  <X className="w-5 h-5 text-zinc-400" />
                </button>
              </div>

              <form onSubmit={handleSaveCustomer} className="p-6 space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Customer Name</label>
                    <input
                      required
                      type="text"
                      value={customerForm.name}
                      onChange={(e) => setCustomerForm({ ...customerForm, name: e.target.value })}
                      className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Shop Name</label>
                    <input
                      type="text"
                      value={customerForm.shopName}
                      onChange={(e) => setCustomerForm({ ...customerForm, shopName: e.target.value })}
                      className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Phone</label>
                    <input
                      type="text"
                      value={customerForm.phone}
                      onChange={(e) => setCustomerForm({ ...customerForm, phone: e.target.value })}
                      className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Route</label>
                    <input
                      type="text"
                      value={customerForm.route}
                      onChange={(e) => setCustomerForm({ ...customerForm, route: e.target.value })}
                      className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Email</label>
                    <input
                      type="email"
                      value={customerForm.email}
                      onChange={(e) => setCustomerForm({ ...customerForm, email: e.target.value })}
                      className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">GSTIN (GST Number)</label>
                    <input
                      type="text"
                      placeholder="e.g. 32ABCDE1234F1Z5"
                      value={customerForm.gstin || ''}
                      onChange={(e) => setCustomerForm({ ...customerForm, gstin: e.target.value })}
                      className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500 font-mono uppercase"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-xs font-bold text-zinc-400 uppercase mb-1">Address</label>
                    <textarea
                      value={customerForm.address}
                      onChange={(e) => setCustomerForm({ ...customerForm, address: e.target.value })}
                      className="w-full px-4 py-2 bg-zinc-50 border border-zinc-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500 h-20 resize-none"
                    />
                  </div>
                </div>

                <div className="pt-4">
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full py-3 bg-orange-500 text-white rounded-xl font-bold shadow-lg shadow-orange-100 hover:bg-orange-600 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {isSubmitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
                    {editingCustomer ? 'Save Changes' : 'Create Customer'}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Customer Ledger PDF Modal */}
      <AnimatePresence>
      {/* Customer Ledger Modal */}
      {isLedgerModalOpen && ledgerCustomer && currentOrg && (
        <CustomerLedgerModal
          isOpen={isLedgerModalOpen}
          onClose={() => {
            setIsLedgerModalOpen(false);
            setLedgerCustomer(null);
          }}
          customer={ledgerCustomer}
          currentOrg={currentOrg}
          sales={ledgerSales}
          paymentRecords={ledgerPaymentRecords}
          itemsMap={itemsMap}
        />
      )}
      </AnimatePresence>

      <SuperDeleteConfirmModal
        isOpen={!!customerToDelete}
        onClose={() => setCustomerToDelete(null)}
        onConfirm={async () => {
          if (customerToDelete) {
            await handleDeleteCustomer(customerToDelete);
            setCustomerToDelete(null);
          }
        }}
        title="Delete Customer Profile?"
        message={`Are you sure you want to permanently delete customer "${customerToDelete?.name}"? All associated transaction histories under this customer will be affected. This action cannot be undone.`}
      />

      {/* Customer Reorder Timelines Popup Modal */}
      {selectedCustomerForReorder && (
        <CustomerReorderModal
          isOpen={Boolean(selectedCustomerForReorder)}
          onClose={() => setSelectedCustomerForReorder(null)}
          customer={selectedCustomerForReorder}
          sales={sales?.filter((s) => s.customerId === selectedCustomerForReorder.id) || []}
          productCatalog={productCatalogMap}
          onProductClick={(pred) => {
            setSelectedProductForHistory({
              customer: selectedCustomerForReorder,
              prediction: pred,
            });
          }}
        />
      )}

      {/* Product Purchase History Drill-down Modal */}
      {selectedProductForHistory && (
        <ProductPurchaseHistoryModal
          isOpen={Boolean(selectedProductForHistory)}
          onClose={() => setSelectedProductForHistory(null)}
          customer={selectedProductForHistory.customer}
          prediction={selectedProductForHistory.prediction}
          sales={sales}
          currency={currentOrg?.settings?.currency}
        />
      )}
    </div>
  );
}
