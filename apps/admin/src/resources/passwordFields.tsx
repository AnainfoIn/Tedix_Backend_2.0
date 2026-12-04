import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import { Alert, Box, Button, IconButton, InputAdornment, Stack, TextField, Tooltip, Typography } from '@mui/material';
import { useState } from 'react';
import { ValidationError, useInput } from 'react-admin';
import { useFormContext, useWatch } from 'react-hook-form';
import { C } from '../theme';

/**
 * Admin password rules, the same as the API (apps/api/src/admin/auth/password.ts):
 * 10+ characters (at most 72 bytes), a letter and a number, no spaces, not the email.
 */
export const PASSWORD_MIN = 10;
const MAX_BYTES = 72;

export function passwordChecks(password: string, email?: string | null) {
  const lower = password.toLowerCase();
  const mail = (email ?? '').trim().toLowerCase();
  const local = mail.split('@')[0] ?? '';
  return [
    { label: `At least ${PASSWORD_MIN} characters`, ok: password.length >= PASSWORD_MIN && new TextEncoder().encode(password).length <= MAX_BYTES },
    { label: 'A letter and a number', ok: /\p{L}/u.test(password) && /\d/.test(password) },
    { label: 'No spaces', ok: password.length > 0 && !/\s/.test(password) },
    { label: 'Does not contain the email', ok: password.length > 0 && !(mail && (lower.includes(mail) || (local.length >= 4 && lower.includes(local)))) },
  ];
}

export function passwordProblem(password: string, email?: string | null): string | undefined {
  if (!password) return 'Enter a password';
  if (new TextEncoder().encode(password).length > MAX_BYTES) return `At most ${MAX_BYTES} characters`;
  const failed = passwordChecks(password, email).find((c) => !c.ok);
  return failed ? `Password needs: ${failed.label.toLowerCase()}` : undefined;
}

/** A random 16-character password with letters and numbers (no look-alike characters such as 0/O, 1/l). */
export function generatePassword(length = 16): string {
  const letters = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const all = letters + digits + '!#%+=?@';
  const pick = (set: string) => set[crypto.getRandomValues(new Uint32Array(1))[0] % set.length];
  for (;;) {
    const value = Array.from({ length }, () => pick(all)).join('');
    if (/[a-z]/i.test(value) && /\d/.test(value)) return value;
  }
}

/** The rule checklist under a password field, ticking as the admin types. */
export function PasswordChecklist({ password, email }: { password: string; email?: string | null }) {
  return (
    <Stack direction="row" flexWrap="wrap" useFlexGap columnGap={2} rowGap={0.5} sx={{ mt: 0.5, mb: 1 }}>
      {passwordChecks(password, email).map((c) => (
        <Stack key={c.label} direction="row" spacing={0.5} alignItems="center" sx={{ color: c.ok ? '#1E6B37' : C.muted }}>
          {c.ok ? <CheckCircleIcon sx={{ fontSize: 15 }} /> : <RadioButtonUncheckedIcon sx={{ fontSize: 15 }} />}
          <Typography variant="caption">{c.label}</Typography>
        </Stack>
      ))}
    </Stack>
  );
}

/** Shows a generated password once, with a Copy button and a reminder to share it safely. */
export function GeneratedPassword({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Alert severity="info" icon={false} sx={{ mb: 1.5, '& .MuiAlert-message': { width: '100%' } }}>
      <Stack direction="row" alignItems="center" spacing={1}>
        <Box component="code" sx={{ fontSize: 15, fontWeight: 600, letterSpacing: '.03em', flex: 1, wordBreak: 'break-all' }}>{value}</Box>
        <Button size="small" startIcon={<ContentCopyIcon fontSize="small" />} onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
      </Stack>
      <Typography variant="caption" color="text.secondary">
        Copy it now and share it with the admin privately (not by email or chat in plain text). It is not shown again after saving.
      </Typography>
    </Alert>
  );
}

const visibilityAdornment = (shown: boolean, toggle: () => void) => (
  <InputAdornment position="end">
    <Tooltip title={shown ? 'Hide' : 'Show'}>
      <IconButton size="small" onClick={toggle} edge="end" aria-label={shown ? 'Hide password' : 'Show password'}>
        {shown ? <VisibilityOffIcon fontSize="small" /> : <VisibilityIcon fontSize="small" />}
      </IconButton>
    </Tooltip>
  </InputAdornment>
);

/**
 * Password + confirmation inside a react-admin form (`password`, `passwordConfirmation`), with
 * Generate, show/hide, the live rule checklist and the API's field errors.
 */
export function PasswordFields({ emailSource = 'email', email: fixedEmail }: { emailSource?: string; email?: string }) {
  const { setValue } = useFormContext();
  const watchedEmail = useWatch({ name: emailSource }) as string | undefined;
  const email = fixedEmail ?? watchedEmail;
  const [shown, setShown] = useState(false);
  const [generated, setGenerated] = useState<string | null>(null);
  const password = useInput({ source: 'password', validate: (v: string) => passwordProblem(v ?? '', email) });
  const confirmation = useInput({
    source: 'passwordConfirmation',
    validate: (v: string, all: Record<string, unknown>) => (!v ? 'Repeat the password' : v !== all.password ? "Doesn't match the password" : undefined),
  });
  const value = String(password.field.value ?? '');

  const generate = () => {
    const next = generatePassword();
    setValue('password', next, { shouldDirty: true, shouldValidate: true });
    setValue('passwordConfirmation', next, { shouldDirty: true, shouldValidate: true });
    setGenerated(next);
    setShown(true);
  };
  // react-admin keeps validation messages in its own format: ValidationError shows them as text.
  const error = (input: typeof password) => {
    const message = input.fieldState.invalid && (input.fieldState.isTouched || input.formState.isSubmitted) ? input.fieldState.error?.message : undefined;
    return message ? <ValidationError error={message} /> : undefined;
  };

  return (
    <Box sx={{ maxWidth: 520 }}>
      {generated && generated === value && <GeneratedPassword value={generated} />}
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <TextField
          {...password.field}
          value={value}
          label="Password"
          type={shown ? 'text' : 'password'}
          autoComplete="new-password"
          fullWidth
          size="small"
          error={!!error(password)}
          helperText={error(password)}
          InputProps={{ endAdornment: visibilityAdornment(shown, () => setShown(!shown)) }}
        />
        <Button variant="outlined" onClick={generate} sx={{ whiteSpace: 'nowrap', height: 40 }}>Generate</Button>
      </Stack>
      <PasswordChecklist password={value} email={email} />
      <TextField
        {...confirmation.field}
        value={String(confirmation.field.value ?? '')}
        label="Confirm password"
        type={shown ? 'text' : 'password'}
        autoComplete="new-password"
        fullWidth
        size="small"
        error={!!error(confirmation)}
        helperText={error(confirmation) ?? ' '}
      />
    </Box>
  );
}

/** Password field for plain (non react-admin) forms such as dialogs and My Account. */
export function PlainPasswordField({ label, value, onChange, error, autoComplete = 'current-password', autoFocus, reserveHelper = true }: {
  label: string; value: string; onChange: (v: string) => void; error?: string; autoComplete?: string; autoFocus?: boolean;
  /** Keep an empty line under the field for an error (false when a checklist follows). */
  reserveHelper?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <TextField
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      type={shown ? 'text' : 'password'}
      autoComplete={autoComplete}
      autoFocus={autoFocus}
      fullWidth
      size="small"
      error={!!error}
      helperText={error ?? (reserveHelper ? ' ' : undefined)}
      InputProps={{ endAdornment: visibilityAdornment(shown, () => setShown(!shown)) }}
    />
  );
}

/** New password + confirmation for plain forms, with Generate and the checklist. */
export function NewPasswordPair({ email, password, confirmation, onChange, errors }: {
  email?: string | null;
  password: string;
  confirmation: string;
  onChange: (password: string, confirmation: string) => void;
  errors?: { password?: string; confirmation?: string };
}) {
  const [generated, setGenerated] = useState<string | null>(null);
  const generate = () => {
    const next = generatePassword();
    setGenerated(next);
    onChange(next, next);
  };
  return (
    <Box>
      {generated && generated === password && <GeneratedPassword value={generated} />}
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <PlainPasswordField label="New password" value={password} onChange={(v) => onChange(v, confirmation)} error={errors?.password} autoComplete="new-password" reserveHelper={false} />
        <Button variant="outlined" onClick={generate} sx={{ whiteSpace: 'nowrap', height: 40 }}>Generate</Button>
      </Stack>
      <PasswordChecklist password={password} email={email} />
      <PlainPasswordField label="Confirm new password" value={confirmation} onChange={(v) => onChange(password, v)} error={errors?.confirmation} autoComplete="new-password" />
    </Box>
  );
}

/** Field errors from a 422 answer of the API ({ errors: { field: [messages] } }). */
export function fieldErrors(e: unknown): Record<string, string> {
  const body = (e as { body?: { errors?: Record<string, string[]> } })?.body;
  return Object.fromEntries(Object.entries(body?.errors ?? {}).map(([k, v]) => [k, v.join(', ')]));
}
