export const SECTION_UNLOCK_PASSCODE = '2580';

export const readSessionFlag = (key: string): boolean => {
  try {
    return typeof window !== 'undefined' && window.sessionStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
};

export const writeSessionFlag = (key: string, unlocked: boolean) => {
  try {
    if (typeof window === 'undefined') return;
    if (unlocked) {
      window.sessionStorage.setItem(key, 'true');
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
};
