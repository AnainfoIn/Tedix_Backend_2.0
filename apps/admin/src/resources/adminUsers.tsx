import { Alert, Box, Button as MuiButton, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import {
  Create, Datagrid, Edit, EditButton, FunctionField, List, SearchInput, SelectInput, Show, SimpleForm, TextInput,
  email as emailFormat, maxLength, required, useCanAccess, useNotify, useRecordContext, useRedirect, useRefresh,
} from 'react-admin';
import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { apiFetch, getSession } from '../api';
import { DetailHeader, EmptyState, Facts, FormButtons, FormColumn, ListToolbar, Rec, SafeDelete, Section, StateBadge, fmtDate, fmtDateTime } from './leadership/shared';
import { NewPasswordPair, PasswordFields, fieldErrors, passwordProblem } from './passwordFields';

/**
 * Admin Users: everyone who can sign in to this panel. Every admin has the Admin role.
 * Admins create and manage other admins here; their own email, password and two-factor
 * authentication are in My Account. Nobody sees another admin's 2FA secret.
 */

const EMAIL_RULES = [required('Enter an email address'), emailFormat('Enter a valid email address'), maxLength(60, 'At most 60 characters')];
const isMe = (id: unknown) => String(getSession()?.admin.id ?? '') === String(id ?? '');

const twoFactorState = (on: unknown) =>
  on
    ? { key: 'on', label: '2FA on', tone: 'success' as const }
    : { key: 'off', label: '2FA off', tone: 'neutral' as const, note: 'Signs in with a password only. They can turn on 2FA in My Account.' };

const YouChip = () => <Chip size="small" label="You" sx={{ height: 20, fontWeight: 600 }} />;

// ------------------------------------------------------------------ list

export function AdminUserList() {
  return (
    <List
      title="Admin Users"
      filters={[
        <SearchInput key="q" source="q" alwaysOn placeholder="Search by email" />,
        <SelectInput key="2fa" source="twoFactorEnabled" label="Two-factor" choices={[{ id: 'true', name: '2FA on' }, { id: 'false', name: '2FA off' }]} alwaysOn emptyText="All" />,
      ]}
      actions={<ListToolbar createLabel="New admin" />}
      sort={{ field: 'email', order: 'ASC' }}
      perPage={25}
      empty={<EmptyState title="No admins found" text="Admins are the people who can sign in to this panel." createLabel="Add an admin" />}
    >
      <Datagrid rowClick="show" bulkActionButtons={false}>
        <FunctionField
          label="Email"
          sortBy="email"
          render={(r: Rec) => (
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.email}</Typography>
              {isMe(r.id) && <YouChip />}
            </Stack>
          )}
        />
        <FunctionField label="Role" sortable={false} render={(r: Rec) => r.role?.name ?? '—'} />
        <FunctionField label="Two-factor" sortable={false} render={(r: Rec) => <StateBadge state={twoFactorState(r.twoFactorEnabled)} />} />
        <FunctionField label="Added" sortBy="createdAt" render={(r: Rec) => fmtDate(r.createdAt)} />
      </Datagrid>
    </List>
  );
}

// ------------------------------------------------------------------ detail page

function ResetPasswordDialog({ admin, onClose }: { admin: Rec; onClose: () => void }) {
  const notify = useNotify();
  const refresh = useRefresh();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [errors, setErrors] = useState<{ password?: string; confirmation?: string; base?: string }>({});
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const problem = passwordProblem(password, admin.email);
    const mismatch = !confirmation ? 'Repeat the password' : confirmation !== password ? "Doesn't match the password" : undefined;
    if (problem || mismatch) return setErrors({ password: problem, confirmation: mismatch });
    setSaving(true);
    try {
      await apiFetch(`/admin_users/${admin.id}/reset_password`, { method: 'POST', body: JSON.stringify({ password, passwordConfirmation: confirmation }) });
      notify(`New password set for ${admin.email}. They were signed out of all devices.`, { type: 'success' });
      refresh();
      onClose();
    } catch (e) {
      const f = fieldErrors(e);
      setErrors({ password: f.password, base: f.base ?? (f.password ? undefined : (e as Error).message) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Reset password</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Set a new password for <b>{admin.email}</b>. They are signed out of every device and sign in again with the new password.
          Share it with them privately; they can change it in My Account.
        </Typography>
        {errors.base && <Alert severity="error" sx={{ mb: 2 }}>{errors.base}</Alert>}
        <NewPasswordPair
          email={admin.email}
          password={password}
          confirmation={confirmation}
          onChange={(p, c) => { setPassword(p); setConfirmation(c); setErrors({}); }}
          errors={errors}
        />
      </DialogContent>
      <DialogActions>
        <MuiButton onClick={onClose} disabled={saving}>Cancel</MuiButton>
        <MuiButton variant="contained" onClick={save} disabled={saving}>Set new password</MuiButton>
      </DialogActions>
    </Dialog>
  );
}

function ResetTwoFactorDialog({ admin, onClose }: { admin: Rec; onClose: () => void }) {
  const notify = useNotify();
  const refresh = useRefresh();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reset = async () => {
    setSaving(true);
    try {
      await apiFetch(`/admin_users/${admin.id}/reset_2fa`, { method: 'POST' });
      notify(`Two-factor authentication turned off for ${admin.email}.`, { type: 'success' });
      refresh();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onClose={saving ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Reset two-factor authentication?</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Typography variant="body2">
          Use this when <b>{admin.email}</b> has lost access to their authenticator app. Two-factor authentication is turned off:
          they sign in with their password only, then set it up again in My Account.
        </Typography>
      </DialogContent>
      <DialogActions>
        <MuiButton onClick={onClose} disabled={saving}>Cancel</MuiButton>
        <MuiButton variant="contained" color="warning" onClick={reset} disabled={saving}>Reset 2FA</MuiButton>
      </DialogActions>
    </Dialog>
  );
}

function AdminUserDetails() {
  const r = useRecordContext<Rec>();
  const { canAccess: canManage } = useCanAccess({ action: 'edit', resource: 'admin_users' });
  const [dialog, setDialog] = useState<'password' | '2fa' | null>(null);
  if (!r) return null;
  const me = isMe(r.id);
  const manage = canManage && !me;

  return (
    <Box sx={{ maxWidth: 900 }}>
      <DetailHeader
        crumb={{ label: 'Admin Users', to: '/admin_users' }}
        id={r.id}
        title={r.email}
        badges={<>{me && <YouChip />}<StateBadge state={twoFactorState(r.twoFactorEnabled)} /></>}
        actions={manage ? (
          <>
            <EditButton label="Edit email" />
            <SafeDelete confirmTitle={`Delete ${r.email}?`} confirmContent="They can no longer sign in to the admin panel. This can't be undone." />
          </>
        ) : undefined}
      />
      {me && (
        <Alert severity="info" sx={{ mb: 2 }} action={<MuiButton component={Link} to="/account" size="small">Open My Account</MuiButton>}>
          This is your account. Change your email, password and two-factor authentication in My Account.
        </Alert>
      )}
      <Section title="Account">
        <Facts items={[['Email', r.email], ['Role', r.role?.name ?? '—']]} />
      </Section>
      {manage && (
        <Section title="Sign-in & security" subtitle="Admins manage their own password and two-factor authentication in My Account. Use these only when someone is locked out.">
          <Stack spacing={2}>
            <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={1}>
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>Password</Typography>
                <Typography variant="body2" color="text.secondary">Set a new password if they forgot theirs. They are signed out of every device.</Typography>
              </Box>
              <MuiButton variant="outlined" size="small" onClick={() => setDialog('password')} sx={{ alignSelf: 'flex-start', whiteSpace: 'nowrap' }}>Reset password</MuiButton>
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={1}>
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>Two-factor authentication</Typography>
                <Typography variant="body2" color="text.secondary">
                  {r.twoFactorEnabled ? 'On. Reset it if they lost their phone or authenticator app.' : 'Off. Only they can turn it on, in My Account.'}
                </Typography>
              </Box>
              <MuiButton variant="outlined" size="small" color="warning" disabled={!r.twoFactorEnabled} onClick={() => setDialog('2fa')} sx={{ alignSelf: 'flex-start', whiteSpace: 'nowrap' }}>Reset 2FA</MuiButton>
            </Stack>
          </Stack>
        </Section>
      )}
      <Section title="Record">
        <Facts items={[['Added', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
      </Section>
      {dialog === 'password' && <ResetPasswordDialog admin={r} onClose={() => setDialog(null)} />}
      {dialog === '2fa' && <ResetTwoFactorDialog admin={r} onClose={() => setDialog(null)} />}
    </Box>
  );
}

export function AdminUserShow() {
  return (
    <Show component="div" actions={false} title="Admin user">
      <AdminUserDetails />
    </Show>
  );
}

// ------------------------------------------------------------------ create and edit

export function AdminUserCreate() {
  const notify = useNotify();
  const redirect = useRedirect();
  const onSuccess = (data: Rec) => {
    notify(`Admin ${data.email} created. Share the password with them privately.`, { type: 'success' });
    redirect('show', 'admin_users', data.id);
  };
  return (
    <Create title="New admin" component="div" mutationOptions={{ onSuccess }} transform={(d: Rec) => ({ email: d.email, password: d.password, passwordConfirmation: d.passwordConfirmation })}>
      <SimpleForm toolbar={<FormButtons saveLabel="Create admin" cancelTo="/admin_users" />} sx={{ p: 0 }}>
        <FormColumn>
          <Section title="Account" subtitle="The new admin signs in with this email and gets full access to the admin panel.">
            <TextInput source="email" label="Email" type="email" validate={EMAIL_RULES} fullWidth sx={{ maxWidth: 520 }} autoComplete="off" />
            <Typography variant="body2" color="text.secondary">Role: <b>Admin</b></Typography>
          </Section>
          <Section title="Password" subtitle="Generate a strong password, or type one. Share it with the new admin privately; they can change it and turn on two-factor authentication in My Account.">
            <PasswordFields />
          </Section>
        </FormColumn>
      </SimpleForm>
    </Create>
  );
}

function AdminUserEditForm() {
  const r = useRecordContext<Rec>();
  if (r && isMe(r.id)) return <Navigate to="/account" replace />;
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save email" cancelTo={`/admin_users/${r?.id}/show`} />} sx={{ p: 0 }}>
      <FormColumn>
        <Section title="Email" subtitle="They sign in with the new email from now on. Their password and two-factor authentication stay the same.">
          <TextInput source="email" label="Email" type="email" validate={EMAIL_RULES} fullWidth sx={{ maxWidth: 520 }} />
        </Section>
      </FormColumn>
    </SimpleForm>
  );
}

export function AdminUserEdit() {
  const { id } = useParams();
  if (isMe(id)) return <Navigate to="/account" replace />;
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" title="Edit admin" transform={(d: Rec) => ({ email: d.email })}>
      <AdminUserEditForm />
    </Edit>
  );
}
