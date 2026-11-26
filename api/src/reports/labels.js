// Shared labels for exam reports (violations, risk levels).

// Human-readable violation categories (shared by PDF / Excel exports)
export const VIOLATION_LABELS = {
  tab_switch: 'Tab / window switch', fullscreen_exit: 'Left full screen',
  copy_attempt: 'Copy attempt', focus_lost: 'Lost focus',
  camera_off: 'Camera turned off', other: 'Other',
};

export const riskLevel = (n) => (n >= 5 ? 'HIGH' : n >= 2 ? 'MEDIUM' : 'LOW');
export const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : null);
