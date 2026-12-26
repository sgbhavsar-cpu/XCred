import { encrypt, decrypt, generateCredentialKey, encryptKeyWithPublicKey, decryptKeyWithPrivateKey } from './crypto';

export interface CredentialPayload {
  name: string;
  [key: string]: unknown;
}

export async function encryptCredentialData(
  data: CredentialPayload,
  userPublicKey: string
): Promise<{ encryptedData: string; dataIv: string; encryptedCredentialKey: string }> {
  const credentialKey = await generateCredentialKey();
  const { ciphertext: encryptedData, iv: dataIv } = await encrypt(credentialKey, JSON.stringify(data));
  const encryptedCredentialKey = await encryptKeyWithPublicKey(userPublicKey, credentialKey);
  return { encryptedData, dataIv, encryptedCredentialKey };
}

/** Encrypts an edited payload with the credential's EXISTING key. Edits must never mint a new key:
 *  attachments and everyone the credential is shared with depend on the current one. */
export async function reencryptCredentialData(
  data: CredentialPayload,
  encryptedCredentialKey: string,
  userPrivateKey: CryptoKey
): Promise<{ encryptedData: string; dataIv: string; encryptedCredentialKey: string }> {
  const credentialKey = await decryptKeyWithPrivateKey(userPrivateKey, encryptedCredentialKey);
  const { ciphertext: encryptedData, iv: dataIv } = await encrypt(credentialKey, JSON.stringify(data));
  return { encryptedData, dataIv, encryptedCredentialKey };
}

export async function decryptCredentialData(
  encryptedData: string,
  dataIv: string,
  encryptedCredentialKey: string,
  userPrivateKey: CryptoKey
): Promise<Record<string, string>> {
  const credentialKey = await decryptKeyWithPrivateKey(userPrivateKey, encryptedCredentialKey);
  const plaintext = await decrypt(credentialKey, encryptedData, dataIv);
  return JSON.parse(plaintext);
}

export interface FieldDef {
  key: string;
  label: string;
  type: 'text' | 'password' | 'textarea' | 'select' | 'url' | 'list' | 'accounts';
  placeholder?: string;
  optional?: boolean;
  options?: string[];
  rows?: number;
  // Drives the "open" action shown next to the field (see lib/links.ts). 'url'-type fields
  // already get an open action via `type`; this covers everything else that's launchable.
  linkType?: 'email' | 'tel' | 'ssh' | 'network-device-ip' | 'rdp' | 'rdp-ip' | 'ssh-ip';
  // Secret values that aren't `password`-typed (card numbers, private keys, recovery codes, …):
  // excluded from search exactly like password fields are.
  noSearch?: boolean;
  // Show a non-blocking inline warning for list items that don't look like this kind of value.
  validate?: 'ipv4';
}

export const CREDENTIAL_FIELDS: Record<string, FieldDef[]> = {
  WebsiteLogin: [
    { key: 'url', label: 'URL', type: 'url', placeholder: 'https://example.com' },
    { key: 'username', label: 'Username / Email', type: 'text', placeholder: 'you@example.com' },
    { key: 'password', label: 'Password', type: 'password' },
    { key: 'totp', label: 'TOTP Secret', type: 'text', placeholder: 'Optional', optional: true, noSearch: true },
    { key: 'recoveryEmail', label: 'Recovery Email', type: 'text', optional: true, linkType: 'email' },
    { key: 'recoveryPhone', label: 'Recovery Phone', type: 'text', optional: true, linkType: 'tel' },
  ],
  Database: [
    { key: 'host', label: 'Host', type: 'text', placeholder: 'db.example.com' },
    { key: 'port', label: 'Port', type: 'text', placeholder: '5432' },
    { key: 'database', label: 'Database Name', type: 'text' },
    { key: 'username', label: 'Username', type: 'text' },
    { key: 'password', label: 'Password', type: 'password' },
    { key: 'connectionType', label: 'Connection Type', type: 'select', options: ['PostgreSQL', 'MySQL', 'SQL Server', 'Oracle', 'MongoDB', 'Redis', 'SQLite', 'Other'] },
  ],
  ApiKey: [
    { key: 'serviceName', label: 'Service Name', type: 'text', placeholder: 'Stripe, AWS, GitHub…' },
    { key: 'keyValue', label: 'API Key / Token', type: 'password' },
    { key: 'keyId', label: 'Key ID / Client ID', type: 'text', optional: true },
    { key: 'environment', label: 'Environment', type: 'select', options: ['Production', 'Staging', 'Development', 'Testing'] },
  ],
  SshKey: [
    { key: 'host', label: 'Host / Server', type: 'text', placeholder: 'server.example.com', optional: true, linkType: 'ssh' },
    { key: 'username', label: 'Username', type: 'text', optional: true },
    { key: 'privateKey', label: 'Private Key', type: 'textarea', placeholder: '-----BEGIN RSA PRIVATE KEY-----', rows: 6, noSearch: true },
    { key: 'publicKey', label: 'Public Key', type: 'textarea', placeholder: 'ssh-rsa AAAA…', optional: true, rows: 3 },
    { key: 'passphrase', label: 'Passphrase', type: 'password', optional: true },
  ],
  CreditCard: [
    { key: 'cardholderName', label: 'Cardholder Name', type: 'text' },
    { key: 'cardNumber', label: 'Card Number', type: 'text', placeholder: '•••• •••• •••• ••••', noSearch: true },
    { key: 'cardNetwork', label: 'Card Network', type: 'select', optional: true, options: ['Visa', 'Mastercard', 'RuPay', 'Amex', 'Other'] },
    { key: 'expiryMonth', label: 'Expiry Month', type: 'text', placeholder: 'MM' },
    { key: 'expiryYear', label: 'Expiry Year', type: 'text', placeholder: 'YYYY' },
    { key: 'cvv', label: 'CVV', type: 'password' },
    { key: 'atmPin', label: 'ATM PIN', type: 'password', optional: true },
    { key: 'billingAddress', label: 'Billing Address', type: 'textarea', optional: true, rows: 2 },
  ],
  SecureNote: [
    { key: 'body', label: 'Note Content', type: 'textarea', rows: 8 },
  ],
  WiFi: [
    { key: 'ssid', label: 'Network Name (SSID)', type: 'text' },
    { key: 'password', label: 'Password', type: 'password' },
    { key: 'securityType', label: 'Security Type', type: 'select', options: ['WPA3', 'WPA2', 'WPA', 'WEP', 'Open'] },
  ],
  SoftwareLicense: [
    { key: 'productName', label: 'Product Name', type: 'text' },
    { key: 'licenseKey', label: 'License Key', type: 'password' },
    { key: 'licenseHolder', label: 'License Holder', type: 'text', optional: true },
    { key: 'seats', label: 'Seats / Quantity', type: 'text', optional: true },
    { key: 'vendor', label: 'Vendor', type: 'text', optional: true },
  ],
  Certificate: [
    { key: 'certificate', label: 'Certificate (PEM)', type: 'textarea', placeholder: '-----BEGIN CERTIFICATE-----', rows: 6, noSearch: true },
    { key: 'privateKey', label: 'Private Key (PEM)', type: 'textarea', placeholder: '-----BEGIN PRIVATE KEY-----', optional: true, rows: 6, noSearch: true },
    { key: 'passphrase', label: 'Passphrase', type: 'password', optional: true },
    { key: 'issuer', label: 'Issuer / CA', type: 'text', optional: true },
  ],
  EnvironmentVariables: [
    { key: 'content', label: 'Environment Variables (.env format)', type: 'textarea', rows: 10, placeholder: 'DATABASE_URL=postgresql://...\nAPI_KEY=sk-...', noSearch: true },
  ],
  BankAccount: [
    { key: 'bankName', label: 'Bank Name', type: 'text' },
    { key: 'accountHolderName', label: 'Account Holder Name', type: 'text' },
    { key: 'accountNumber', label: 'Account Number', type: 'text' },
    { key: 'ifscSwiftCode', label: 'IFSC / SWIFT Code', type: 'text' },
    { key: 'branch', label: 'Branch', type: 'text', optional: true },
    { key: 'accountType', label: 'Account Type', type: 'select', options: ['Savings', 'Current', 'Salary', 'Fixed Deposit', 'Loan', 'Other'] },
    { key: 'customerId', label: 'Customer ID (CIF)', type: 'text', optional: true },
    { key: 'loginPassword', label: 'Login Password', type: 'password' },
    { key: 'transactionPassword', label: 'Transaction Password', type: 'password' },
  ],
  MobileBankingPin: [
    { key: 'bankOrAppName', label: 'Bank / App Name', type: 'text' },
    { key: 'mobileNumber', label: 'Mobile Number', type: 'text', linkType: 'tel' },
    { key: 'customerId', label: 'Customer ID', type: 'text', optional: true },
    { key: 'loginPin', label: 'Login PIN', type: 'password' },
    { key: 'transactionPin', label: 'Transaction PIN (MPIN)', type: 'password' },
  ],
  NetworkDevice: [
    { key: 'deviceName', label: 'Device Name', type: 'text' },
    { key: 'ipAddresses', label: 'IP Address(es)', type: 'list', placeholder: '192.168.1.1', linkType: 'network-device-ip' },
    { key: 'protocol', label: 'Protocol', type: 'select', options: ['Web', 'Telnet', 'SSH', 'Other'] },
    { key: 'port', label: 'Port', type: 'text', optional: true },
    { key: 'username', label: 'Username', type: 'text' },
    { key: 'password', label: 'Password', type: 'password' },
  ],
  Rdp: [
    { key: 'host', label: 'Host / Server', type: 'text', placeholder: 'server.example.com or 192.168.1.10', linkType: 'rdp' },
    { key: 'port', label: 'Port', type: 'text', placeholder: '3389', optional: true },
    { key: 'domain', label: 'Domain', type: 'text', optional: true, placeholder: 'CONTOSO (leave blank for a local account)' },
    { key: 'username', label: 'Username', type: 'text' },
    { key: 'password', label: 'Password', type: 'password' },
  ],
  WindowsServer: [
    { key: 'serverOrDomainName', label: 'Server / Domain Name', type: 'text', placeholder: 'server01 or contoso.local' },
    { key: 'ipAddresses', label: 'IP Address(es)', type: 'list', placeholder: '192.168.1.10', linkType: 'rdp-ip', validate: 'ipv4' },
    { key: 'accounts', label: 'Users & Passwords', type: 'accounts' },
  ],
  LinuxServer: [
    { key: 'hostname', label: 'Hostname', type: 'text', placeholder: 'web01.example.com' },
    { key: 'ipAddresses', label: 'IP Address(es)', type: 'list', placeholder: '192.168.1.20', linkType: 'ssh-ip', validate: 'ipv4' },
    { key: 'accounts', label: 'Users & Passwords', type: 'accounts' },
  ],
  EmailAccount: [
    { key: 'emailAddress', label: 'Email Address', type: 'text', placeholder: 'you@example.com', linkType: 'email' },
    { key: 'password', label: 'Password', type: 'password' },
    { key: 'recoveryEmail', label: 'Recovery Email', type: 'text', optional: true, linkType: 'email' },
    { key: 'recoveryPhone', label: 'Recovery Phone', type: 'text', optional: true, linkType: 'tel' },
    { key: 'imapSmtpHost', label: 'IMAP / SMTP Host', type: 'text', optional: true },
  ],
  IdentityDocument: [
    { key: 'documentType', label: 'Document Type', type: 'select', options: ['Passport', 'Aadhaar', 'PAN', 'Driving License', 'Other'] },
    { key: 'documentNumber', label: 'Document Number', type: 'password' },
    { key: 'fullName', label: 'Full Name', type: 'text' },
    { key: 'issueDate', label: 'Issue Date', type: 'text', optional: true, placeholder: 'YYYY-MM-DD' },
    { key: 'expiryDate', label: 'Expiry Date', type: 'text', optional: true, placeholder: 'YYYY-MM-DD' },
  ],
  InsurancePolicy: [
    { key: 'provider', label: 'Provider', type: 'text' },
    { key: 'policyNumber', label: 'Policy Number', type: 'password' },
    { key: 'policyType', label: 'Policy Type', type: 'select', options: ['Life', 'Health', 'Motor', 'Home', 'Travel', 'Other'] },
    { key: 'sumInsured', label: 'Sum Insured', type: 'text', optional: true },
    { key: 'premiumDueDate', label: 'Premium Due Date', type: 'text', optional: true, placeholder: 'YYYY-MM-DD' },
    { key: 'nominee', label: 'Nominee', type: 'text', optional: true },
  ],
  LegalCertificate: [
    { key: 'description', label: 'Description', type: 'textarea', rows: 3, optional: true },
    { key: 'standardName', label: 'Standard Name', type: 'text', placeholder: 'e.g. ISO 27001:2022' },
    { key: 'certificateNumber', label: 'Certificate Number', type: 'text' },
    { key: 'issuingAuthority', label: 'Issuing Authority Name', type: 'text' },
    { key: 'issuingAuthorityWebsite', label: 'Issuing Authority Website', type: 'url', optional: true, placeholder: 'https://' },
    { key: 'verificationUrl', label: 'Verification URL', type: 'url', optional: true, placeholder: 'https://' },
    { key: 'auditedBy', label: 'Audited By (Organization Name)', type: 'text', optional: true },
    { key: 'auditedByWebsite', label: 'Audited By Organization Website', type: 'url', optional: true, placeholder: 'https://' },
    { key: 'leadAuditor', label: 'Lead Auditor', type: 'text', optional: true },
    { key: 'consultantOrganization', label: 'Consultant Organization', type: 'text', optional: true },
    { key: 'consultantWebsite', label: 'Consultant Organization Website', type: 'url', optional: true, placeholder: 'https://' },
    { key: 'leadConsultant', label: 'Lead Consultant', type: 'text', optional: true },
    { key: 'leadConsultantPhone', label: 'Lead Consultant Contact Number', type: 'text', optional: true, linkType: 'tel' },
    { key: 'leadConsultantEmail', label: 'Lead Consultant Email Address', type: 'text', optional: true, linkType: 'email' },
    { key: 'ourRepresentative', label: 'Our Representative', type: 'text', optional: true },
    { key: 'ourRepresentativePhone', label: 'Our Representative Contact Number', type: 'text', optional: true, linkType: 'tel' },
    { key: 'ourRepresentativeEmail', label: 'Our Representative Email Address', type: 'text', optional: true, linkType: 'email' },
  ],
  RecoveryCodes: [
    { key: 'serviceName', label: 'Service Name', type: 'text' },
    { key: 'codes', label: 'Backup / Recovery Codes', type: 'textarea', rows: 8, placeholder: 'One code per line', noSearch: true },
  ],
  Generic: [
    { key: 'username', label: 'Username', type: 'text', optional: true },
    { key: 'password', label: 'Password', type: 'password', optional: true },
  ],
};

export const CREDENTIAL_TYPES = Object.keys(CREDENTIAL_FIELDS);
