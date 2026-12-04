import type { Suggestion } from '@/api/accounts.ts'

type Server = Omit<Suggestion['imap'], 'outside_domain'>

/** Mailroom chose these hosts, so none is outside the domain. */
function preset(provider: string, imap: Server, smtp: Server, authservId: string | null = null): Suggestion {
  return {
    source: 'preset',
    origin: null,
    provider,
    supported: true,
    note: 'app_password',
    login: 'address',
    imap: { ...imap, outside_domain: false },
    smtp: { ...smtp, outside_domain: false },
    authserv_id: authservId,
  }
}

/**
 * The providers offered when a lookup finds nothing: the supported presets of the API's own
 * (`PROVIDERS` in `backend/mailroom/accounts/autoconfig.py`), which answer only for their domains.
 */
export const PRESETS: readonly Suggestion[] = [
  preset(
    'Gmail',
    { host: 'imap.gmail.com', port: 993, tls: 'implicit' },
    { host: 'smtp.gmail.com', port: 465, tls: 'implicit' },
    'mx.google.com',
  ),
  preset(
    'iCloud',
    { host: 'imap.mail.me.com', port: 993, tls: 'implicit' },
    { host: 'smtp.mail.me.com', port: 587, tls: 'starttls' },
  ),
  preset(
    'Fastmail',
    { host: 'imap.fastmail.com', port: 993, tls: 'implicit' },
    { host: 'smtp.fastmail.com', port: 465, tls: 'implicit' },
  ),
  preset(
    'Yahoo',
    { host: 'imap.mail.yahoo.com', port: 993, tls: 'implicit' },
    { host: 'smtp.mail.yahoo.com', port: 465, tls: 'implicit' },
  ),
]

/**
 * Where each provider that wants an app password says how to make one: its own page that makes it
 * where there is one, else its help.
 */
export const APP_PASSWORD_HELP: Readonly<Record<string, string>> = {
  Gmail: 'https://myaccount.google.com/apppasswords',
  iCloud: 'https://support.apple.com/en-us/102654',
  Yahoo: 'https://help.yahoo.com/kb/SLN15241.html',
  Fastmail: 'https://www.fastmail.help/hc/en-us/articles/360058752854',
}
