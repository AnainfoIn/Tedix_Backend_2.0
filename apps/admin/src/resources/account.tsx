import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { Alert, Box, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { Title, useGetIdentity, useNotify } from 'react-admin';
import { apiFetch, getSession, saveSession, Session } from '../api';
import { refreshProfile } from '../authProvider';
import { Facts, Rec, Section, StateBadge, fmtDateTime } from './leadership/shared';
import { NewPasswordPair, PlainPasswordField, fieldErrors, passwordProblem } from './passwordFields';

/**
 * My Account: the signed-in admin's own email, password and two-factor authentication.
 * Every change asks for the current password (2FA: a code from the app as well).
 */

type Errors = Record<string, string | undefined>;
const NOWRAP = { whiteSpace: 'nowrap', flexShrink: 0 } as const;

function useAccount() {
  const [account, setAccount] = useState<Rec | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => apiFetch<{ data: Rec }>('/account').then((r) => setAccount(r.data)).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, []);
  return { account, setAccount, error, reload: load };
}

function Form({ onSubmit, children, actions }: { onSubmit: () => void; children: ReactNode; actions: ReactNode }) {
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(); };
  return (
    <Box component="form" onSubmit={submit} noValidate sx={{ maxWidth: 520, mt: 1 }}>
      {children}
      <Stack direction="row" spacing={1}>{actions}</Stack>
    </Box>
  );
}

// ------------------------------------------------------------------ email

function EmailSection({ account, onSaved }: { account: Rec; onSaved: (a: Rec) => void }) {
  const notify = useNotify();
  const { refetch } = useGetIdentity();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState(account.email as string);
  const [currentPassword, setCurrentPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  const close = () => { setOpen(false); setEmail(account.email); setCurrentPassword(''); setErrors({}); };
  const save = async () => {
    const next: Errors = {
      email: !email.trim() ? 'Enter an email address' : !/^[^\s@]+@([^\s@.]+\.)+[A-Za-z]{2,}$/.test(email.trim()) ? 'Enter a valid email address' : undefined,
      currentPassword: currentPassword ? undefined : 'Enter your current password',
    };
    if (next.email || next.currentPassword) return setErrors(next);
    setSaving(true);
    try {
      const { data } = await apiFetch<{ data: Rec }>('/account/email', { method: 'PUT', body: JSON.stringify({ email, currentPassword }) });
      await refreshProfile();
      refetch();
      onSaved(data);
      notify('Email changed. Use the new email next time you sign in.', { type: 'success' });
      setOpen(false);
      setCurrentPassword('');
    } catch (e) {
      const f = fieldErrors(e);
      setErrors(Object.keys(f).length ? f : { base: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section title="Account" action={!open && <Button size="small" variant="outlined" onClick={() => setOpen(true)} sx={NOWRAP}>Change email</Button>}>
      <Facts items={[['Email', account.email], ['Role', account.role], ['Admin since', fmtDateTime(account.createdAt)]]} columns={3} />
      {open && (
        <Form
          onSubmit={save}
          actions={<><Button type="submit" variant="contained" disabled={saving}>Save email</Button><Button onClick={close} disabled={saving}>Cancel</Button></>}
        >
          <Box sx={{ height: 16 }} />
          {errors.base && <Alert severity="error" sx={{ mb: 2 }}>{errors.base}</Alert>}
          <TextField label="New email" type="email" value={email} onChange={(e) => { setEmail(e.target.value); setErrors({}); }} fullWidth size="small" error={!!errors.email} helperText={errors.email ?? ' '} autoFocus />
          <PlainPasswordField label="Current password" value={currentPassword} onChange={(v) => { setCurrentPassword(v); setErrors({}); }} error={errors.currentPassword} />
          {account.twoFactorEnabled && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5, mt: -1 }}>
              Your authenticator app keeps showing the old email as the account name; the codes keep working.
            </Typography>
          )}
        </Form>
      )}
    </Section>
  );
}

// ------------------------------------------------------------------ password

function PasswordSection({ account }: { account: Rec }) {
  const notify = useNotify();
  const [open, setOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  const close = () => { setOpen(false); setCurrentPassword(''); setPassword(''); setConfirmation(''); setErrors({}); };
  const save = async () => {
    const next: Errors = {
      currentPassword: currentPassword ? undefined : 'Enter your current password',
      password: passwordProblem(password, account.email),
      confirmation: !confirmation ? 'Repeat the new password' : confirmation !== password ? "Doesn't match the new password" : undefined,
    };
    if (Object.values(next).some(Boolean)) return setErrors(next);
    setSaving(true);
    try {
      const { data } = await apiFetch<{ data: Session }>('/account/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, password, passwordConfirmation: confirmation }),
      });
      // The old session ended with the old password: keep working with the new one.
      saveSession({ ...(getSession() as Session), ...data });
      notify('Password changed. You were signed out on your other devices.', { type: 'success' });
      close();
    } catch (e) {
      const f = fieldErrors(e);
      setErrors(Object.keys(f).length ? f : { base: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section
      title="Password"
      subtitle="Changing it signs you out on your other devices."
      action={!open && <Button size="small" variant="outlined" onClick={() => setOpen(true)} sx={NOWRAP}>Change password</Button>}
    >
      {open && (
        <Form
          onSubmit={save}
          actions={<><Button type="submit" variant="contained" disabled={saving}>Change password</Button><Button onClick={close} disabled={saving}>Cancel</Button></>}
        >
          {errors.base && <Alert severity="error" sx={{ mb: 2 }}>{errors.base}</Alert>}
          <PlainPasswordField label="Current password" value={currentPassword} onChange={(v) => { setCurrentPassword(v); setErrors({}); }} error={errors.currentPassword} autoFocus />
          <NewPasswordPair
            email={account.email}
            password={password}
            confirmation={confirmation}
            onChange={(p, c) => { setPassword(p); setConfirmation(c); setErrors({}); }}
            errors={{ password: errors.password, confirmation: errors.confirmation }}
          />
        </Form>
      )}
    </Section>
  );
}

// ------------------------------------------------------------------ two-factor authentication

const codeInput = (code: string, setCode: (v: string) => void, error?: string, autoFocus?: boolean) => (
  <TextField
    label="6-digit code"
    value={code}
    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
    inputProps={{ inputMode: 'numeric', autoComplete: 'one-time-code', maxLength: 6 }}
    fullWidth
    size="small"
    autoFocus={autoFocus}
    error={!!error}
    helperText={error ?? 'From your authenticator app'}
    sx={{ maxWidth: 360 }}
  />
);

function TwoFactorSection({ account, onChange }: { account: Rec; onChange: (a: Rec) => void }) {
  const notify = useNotify();
  const [setup, setSetup] = useState<{ secret: string; qrCodeSvg: string; setupToken: string } | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [code, setCode] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  const reset = () => { setSetup(null); setDisabling(false); setCode(''); setCurrentPassword(''); setErrors({}); };
  const call = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      const f = fieldErrors(e);
      setErrors(Object.keys(f).length ? f : { base: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const start = () => call(async () => {
    const { data } = await apiFetch<{ data: { secret: string; qrCodeSvg: string; setupToken: string } }>('/account/2fa/setup', { method: 'POST' });
    setErrors({});
    setSetup(data);
  });
  const enable = () => {
    if (code.length !== 6) return setErrors({ code: 'Enter the 6-digit code' });
    return call(async () => {
      const { data } = await apiFetch<{ data: Rec }>('/account/2fa/enable', { method: 'POST', body: JSON.stringify({ setupToken: setup!.setupToken, code }) });
      onChange(data);
      await refreshProfile();
      notify('Two-factor authentication is on. You will be asked for a code at every sign-in.', { type: 'success' });
      reset();
    });
  };
  const disable = () => {
    const next: Errors = { currentPassword: currentPassword ? undefined : 'Enter your current password', code: code.length === 6 ? undefined : 'Enter the 6-digit code' };
    if (next.currentPassword || next.code) return setErrors(next);
    return call(async () => {
      const { data } = await apiFetch<{ data: Rec }>('/account/2fa/disable', { method: 'POST', body: JSON.stringify({ currentPassword, code }) });
      onChange(data);
      await refreshProfile();
      notify('Two-factor authentication is off.', { type: 'success' });
      reset();
    });
  };

  const on = !!account.twoFactorEnabled;
  const idle = !setup && !disabling;
  return (
    <Section
      title="Two-factor authentication"
      subtitle="Asks for a code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…) after your password. Recommended for every admin."
      action={idle && (on
        ? <Button size="small" variant="outlined" color="warning" onClick={() => setDisabling(true)} sx={NOWRAP}>Turn off</Button>
        : <Button size="small" variant="contained" onClick={start} disabled={busy} sx={NOWRAP}>Set up</Button>)}
    >
      <StateBadge state={on ? { key: 'on', label: 'On', tone: 'success' } : { key: 'off', label: 'Off', tone: 'warn', note: 'Your account is protected by the password only.' }} />
      {errors.base && <Alert severity="error" sx={{ mt: 2 }}>{errors.base}</Alert>}

      {setup && (
        <Form
          onSubmit={enable}
          actions={<><Button type="submit" variant="contained" disabled={busy}>Turn on</Button><Button onClick={reset} disabled={busy}>Cancel</Button></>}
        >
          <Typography variant="body2" sx={{ mt: 1 }}>1. Scan this QR code with your authenticator app.</Typography>
          <Box sx={{ width: 180, my: 1, '& svg': { width: '100%', height: 'auto' } }} dangerouslySetInnerHTML={{ __html: setup.qrCodeSvg }} />
          <Typography variant="body2" color="text.secondary">
            Can't scan it? Enter this key in the app instead:
          </Typography>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 2 }}>
            <Box component="code" sx={{ fontSize: 14, fontWeight: 600, letterSpacing: '.08em', wordBreak: 'break-all' }}>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</Box>
            <Button size="small" startIcon={<ContentCopyIcon fontSize="small" />} onClick={() => navigator.clipboard?.writeText(setup.secret)}>Copy</Button>
          </Stack>
          <Typography variant="body2" sx={{ mb: 1 }}>2. Enter the 6-digit code the app shows.</Typography>
          {codeInput(code, (v) => { setCode(v); setErrors({}); }, errors.code, true)}
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', my: 1 }}>
            Nothing changes until the code is confirmed. This setup expires after 10 minutes.
          </Typography>
        </Form>
      )}

      {disabling && (
        <Form
          onSubmit={disable}
          actions={<><Button type="submit" variant="contained" color="warning" disabled={busy}>Turn off 2FA</Button><Button onClick={reset} disabled={busy}>Cancel</Button></>}
        >
          <Typography variant="body2" color="text.secondary" sx={{ my: 1 }}>
            Confirm with your password and a current code. Lost your phone? Ask another admin to reset your 2FA in Admin Users.
          </Typography>
          <PlainPasswordField label="Current password" value={currentPassword} onChange={(v) => { setCurrentPassword(v); setErrors({}); }} error={errors.currentPassword} autoFocus />
          {codeInput(code, (v) => { setCode(v); setErrors({}); }, errors.code)}
          <Box sx={{ height: 12 }} />
        </Form>
      )}
    </Section>
  );
}

// ------------------------------------------------------------------ page

export function AccountPage() {
  const { account, setAccount, error } = useAccount();
  return (
    <Box sx={{ maxWidth: 900, mt: 2 }}>
      <Title title="My Account" />
      <Typography variant="h5" sx={{ mb: 2 }}>My Account</Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {!account && !error && <CircularProgress size={24} />}
      {account && (
        <>
          <EmailSection account={account} onSaved={setAccount} />
          <PasswordSection account={account} />
          <TwoFactorSection account={account} onChange={setAccount} />
        </>
      )}
    </Box>
  );
}
