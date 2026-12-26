import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Folder nesting is drawn with a spacer of this many px per level (capped at 4 levels), a smaller
 *  step on phones. Credentials inside a folder use the same steps so they always sit one notch
 *  inside the folder they belong to, however deep it is. */
const MAX_INDENT_LEVELS = 4;
export function folderSpacer(depth: number): { m: number; d: number } {
  const n = Math.min(Math.max(depth, 0), MAX_INDENT_LEVELS);
  return { m: n * 12, d: n * 20 };
}

/** Left padding (px, phone / desktop) for a credential row inside a folder at `depth` (0 = top level).
 *  Level 0 keeps the long-standing 24 / 56; deeper folders add the folder's spacer plus the gap
 *  that follows it in the folder row (12px), so the credential name stays 24px inside the folder name. */
export function credentialIndent(depth: number): { m: number; d: number } {
  if (depth <= 0) return { m: 24, d: 56 };
  const s = folderSpacer(depth);
  return { m: 24 + s.m + 12, d: 56 + s.d + 12 };
}

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(date: string | Date): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(date));
}

export function formatDateTime(date: string | Date): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date));
}

export function daysUntil(date: string | Date): number {
  const diff = new Date(date).getTime() - Date.now();
  return Math.floor(diff / (1000 * 60 * 60 * 24));
}

// Matches the Dashboard's expired-alert convention (DashboardPage.tsx): daysUntilExpiry < 0
// is expired, === 0 ("expires today") is not.
export function isExpired(expiryDate: string | null | undefined): boolean {
  return !!expiryDate && daysUntil(expiryDate) < 0;
}

export function isValidUrl(value: string): boolean {
  if (!value.trim()) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function credentialTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    WebsiteLogin: 'Website Login',
    Database: 'Database',
    ApiKey: 'API Key',
    SshKey: 'SSH Key',
    CreditCard: 'Payment Card',
    SecureNote: 'Secure Note',
    WiFi: 'Wi-Fi',
    SoftwareLicense: 'Software License',
    Certificate: 'Certificate',
    EnvironmentVariables: 'Environment Variables',
    BankAccount: 'Bank Account',
    MobileBankingPin: 'Mobile Banking PIN',
    NetworkDevice: 'Network Device',
    Rdp: 'Remote Desktop (RDP)',
    WindowsServer: 'Windows Server',
    LinuxServer: 'Linux Server',
    EmailAccount: 'Email Account',
    IdentityDocument: 'Identity Document',
    InsurancePolicy: 'Insurance Policy',
    LegalCertificate: 'Legal Certificate',
    RecoveryCodes: 'Recovery Codes',
    Generic: 'Generic',
  };
  return labels[type] ?? type;
}

export function credentialTypeIcon(type: string): string {
  const icons: Record<string, string> = {
    WebsiteLogin: '🌐',
    Database: '🗄️',
    ApiKey: '🔑',
    SshKey: '🖥️',
    CreditCard: '💳',
    SecureNote: '📝',
    WiFi: '📶',
    SoftwareLicense: '📦',
    Certificate: '📜',
    EnvironmentVariables: '⚙️',
    BankAccount: '🏦',
    MobileBankingPin: '📱',
    NetworkDevice: '🌐',
    Rdp: '🖧',
    WindowsServer: '🪟',
    LinuxServer: '🐧',
    EmailAccount: '📧',
    IdentityDocument: '🪪',
    InsurancePolicy: '🛡️',
    LegalCertificate: '⚖️',
    RecoveryCodes: '🔢',
    Generic: '🔒',
  };
  return icons[type] ?? '🔒';
}
