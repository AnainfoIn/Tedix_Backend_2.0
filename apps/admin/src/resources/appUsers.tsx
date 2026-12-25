import {
  Alert, Box, Button as MuiButton, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Radio, RadioGroup, Stack,
  TextField as MuiTextField, Typography,
} from '@mui/material';
import { ReactNode, useMemo, useState } from 'react';
import {
  AutocompleteInput, Datagrid, DateInput, Edit, EditButton, FunctionField, List, ReferenceInput, SearchInput, SelectInput, Show, SimpleForm,
  TextInput, email as emailFormat, maxLength, required, useCanAccess, useNotify, useRecordContext, useRedirect, useRefresh,
} from 'react-admin';
import { useWatch } from 'react-hook-form';
import { Navigate, useParams } from 'react-router-dom';
import { APP_USER_STATES } from '../../../api/src/admin/app-users/app-users.rules';
import { apiFetch } from '../api';
import { dayIso } from '../time';
import {
  DependentSelect, DetailHeader, EmptyState, Facts, FormButtons, FormColumn, ListToolbar, Muted, Rec, Section, State, StateBadge,
  TIME_ZONE, fetchAll, fmtDate, fmtDateTime, toOptions, useAll,
} from './leadership/shared';

/**
 * App Users: the students and teachers of the app. They sign up in the app, so there is no "New" here. Admins look a
 * user up, correct their profile, help them sign in (reset link, verification link, sign out everywhere), suspend
 * them and delete them (the app's anonymisation). Guests that never registered are not listed: they are temporary
 * and the API deletes them within about half an hour.
 */

const RESOURCE = 'app_users';
const EDIT_FIELDS = ['email', 'roleId', 'appLanguageId', 'userName', 'firstName', 'lastName', 'phone', 'parentPhone', 'parentEmail', 'teacherEmail', 'countryId', 'gradeId', 'cityId', 'schoolId'];

function stateBadge(r: Rec): State {
  switch (r.state) {
    case 'unverified':
      return { key: 'unverified', label: 'Not verified', tone: 'warn', note: 'Signed up, but never opened the verification email: cannot sign in yet.' };
    case 'suspended': {
      const s = r.suspension;
      const until = s?.kind === 'until' ? ` until ${fmtDate(s.until)}` : '';
      return { key: 'suspended', label: `Suspended${until}`, tone: 'danger', note: s?.kind === 'blocked' ? 'Blocked in the old admin panel.' : 'Cannot sign in or use the app.' };
    }
    case 'deleted':
      return { key: 'deleted', label: 'Deleted', tone: 'neutral', note: 'Personal data removed; history kept without a name.' };
    default:
      return { key: 'active', label: 'Active', tone: 'success' };
  }
}

const roleName = (r: Rec) => r.role?.name ?? r.roleIdLabel ?? '—';
const PremiumChip = () => <Chip size="small" label="Premium" color="warning" variant="outlined" sx={{ height: 22, fontWeight: 600 }} />;

/** Student and Teacher: the roles of the app (the panel's roles are not offered). */
function useAppRoles() {
  const roles = useAll('roles');
  return useMemo(() => (roles ?? []).filter((r) => ['student', 'teacher'].includes(String(r.name).trim().toLowerCase())).map((r) => ({ id: Number(r.id), name: r.name })), [roles]);
}

// ------------------------------------------------------------------ list

export function AppUserList() {
  const roles = useAppRoles();
  return (
    <List
      title="App Users"
      filters={[
        <SearchInput key="q" source="q" alwaysOn placeholder="Email, user name or name" />,
        <SelectInput key="state" source="state" label="Status" choices={APP_USER_STATES} alwaysOn emptyText="All" />,
        <SelectInput key="role" source="roleId" label="Role" choices={roles} emptyText="All" />,
        <ReferenceInput key="country" source="countryId" reference="countries" perPage={300} sort={{ field: 'name', order: 'ASC' }}>
          <AutocompleteInput label="Country" optionText="name" filterToQuery={(q: string) => ({ q })} sx={{ minWidth: 200 }} />
        </ReferenceInput>,
        <ReferenceInput key="grade" source="gradeId" reference="grades" perPage={200}>
          <AutocompleteInput label="Grade" optionText={(g: Rec) => (g.countryIdLabel ? `${g.name} · ${g.countryIdLabel}` : g.name)} filterToQuery={(q: string) => ({ q })} sx={{ minWidth: 200 }} />
        </ReferenceInput>,
        <SelectInput key="premium" source="premium" label="Premium" choices={[{ id: 'true', name: 'Premium' }, { id: 'false', name: 'Not premium' }]} emptyText="All" />,
        <DateInput key="from" source="createdAt_gte" label="Joined from" />,
        <DateInput key="to" source="createdAt_lte" label="Joined to" />,
      ]}
      actions={<ListToolbar canCreate={false} />}
      sort={{ field: 'id', order: 'DESC' }}
      perPage={25}
      empty={<EmptyState title="No app users yet" text="Students and teachers appear here when they sign up in the app." canCreate={false} />}
    >
      <Datagrid rowClick="show" bulkActionButtons={false}>
        <FunctionField
          label="User"
          sortBy="email"
          render={(r: Rec) => (
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.userName || <Muted>No profile yet</Muted>}</Typography>
              <Typography variant="caption" color="text.secondary">{r.email}</Typography>
            </Box>
          )}
        />
        <FunctionField label="Role" sortBy="roleId" render={roleName} />
        <FunctionField
          label="Country · Grade"
          sortable={false}
          render={(r: Rec) => (r.countryIdLabel || r.gradeIdLabel ? [r.countryIdLabel, r.gradeIdLabel].filter(Boolean).join(' · ') : <Muted>—</Muted>)}
        />
        <FunctionField label="XP" sortBy="totalXp" textAlign="right" render={(r: Rec) => Number(r.totalXp ?? 0).toLocaleString()} />
        <FunctionField label="Plan" sortable={false} render={(r: Rec) => (r.premium ? <PremiumChip /> : <Muted>Free</Muted>)} />
        <FunctionField label="Status" sortable={false} render={(r: Rec) => <StateBadge state={stateBadge({ ...r, suspension: null })} />} />
        <FunctionField label="Last sign-in" sortBy="lastSignInAt" render={(r: Rec) => (r.lastSignInAt ? fmtDateTime(r.lastSignInAt) : <Muted>Never</Muted>)} />
        <FunctionField label="Joined" sortBy="createdAt" render={(r: Rec) => fmtDate(r.createdAt)} />
      </Datagrid>
    </List>
  );
}

// ------------------------------------------------------------------ actions

interface Renewal { plan: string | null; amount: string | null; currency: string | null; periodEnd: string | null }
type Action = 'suspend' | 'reactivate' | 'sign_out' | 'password_reset' | 'resend_verification' | 'delete';

/** One confirmation dialog for every account action; the server answers with the user's updated page. */
function ActionDialog({ user, action, onClose }: { user: Rec; action: Action; onClose: () => void }) {
  const notify = useNotify();
  const refresh = useRefresh();
  const today = dayIso();
  const [mode, setMode] = useState<'until' | 'indefinite'>('until');
  const [until, setUntil] = useState(dayIso(new Date(), 7));
  const renews = action === 'suspend' ? (user.renewal as Renewal | null) : null;
  // A short suspension that ends before the next charge: the renewal can stay. Otherwise a blocked student would be charged.
  const endsBefore = mode === 'until' && !!until && !!renews?.periodEnd && until < renews.periodEnd.slice(0, 10);
  const [chosen, setChosen] = useState<'off' | 'keep' | null>(null);
  const renewal = chosen ?? (endsBefore ? 'keep' : 'off');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const who = <b>{user.userName || user.email}</b>;

  const spec: Record<Action, { title: string; body: ReactNode; confirm: string; color: 'primary' | 'warning' | 'error'; done: string }> = {
    suspend: {
      title: 'Suspend this user?',
      body: <>{who} is signed out of every device and cannot sign in or use the app while suspended. Their progress is kept.</>,
      confirm: 'Suspend',
      color: 'warning',
      done: 'User suspended and signed out everywhere.',
    },
    reactivate: {
      title: 'Reactivate this user?',
      body: <>{who} can sign in and use the app again straight away.</>,
      confirm: 'Reactivate',
      color: 'primary',
      done: 'User reactivated.',
    },
    sign_out: {
      title: 'Sign out of all devices?',
      body: <>{who} is signed out of the app on every phone and browser and signs in again with their email or Google. Use this if a device was lost or shared.</>,
      confirm: 'Sign out everywhere',
      color: 'warning',
      done: 'Signed out of every device.',
    },
    password_reset: {
      title: 'Send a password reset link?',
      body: <>An email with a link to choose a new password goes to <b>{user.email}</b>. The link works for 30 minutes; the current password keeps working until they use it. Accounts created with Google set a password this way.</>,
      confirm: 'Send link',
      color: 'primary',
      done: `Password reset link sent to ${user.email}.`,
    },
    resend_verification: {
      title: 'Resend the verification email?',
      body: <>A new link to verify the email goes to <b>{user.email}</b>; earlier links stop working. They can sign in once they open it. Check the address first: if it has a typo, correct it in Edit.</>,
      confirm: 'Send email',
      color: 'primary',
      done: `Verification email sent to ${user.email}.`,
    },
    delete: {
      title: 'Delete this account?',
      body: (
        <>
          {who}'s personal details (email, names, phones, parent and teacher contacts, city and school, Google link, saved cards and
          addresses) are removed for good and they are signed out everywhere. XP, results and leaderboard places stay, shown as
          "deleted_{user.id}". The email address can sign up again. <b>This can't be undone.</b>
          <br /><br />Not possible while they have an active subscription or a physical prize on its way. No email is sent.
        </>
      ),
      confirm: 'Delete account',
      color: 'error',
      done: 'Account deleted.',
    },
  };
  const s = spec[action];

  const run = async () => {
    setSaving(true);
    setError(null);
    let warning: string | undefined;
    try {
      if (action === 'delete') await apiFetch(`/${RESOURCE}/${user.id}`, { method: 'DELETE' });
      else {
        const body = action === 'suspend' ? JSON.stringify({ until: mode === 'until' ? until : null, ...(renews ? { renewal } : {}) }) : undefined;
        const answer = await apiFetch<{ data?: { renewalWarning?: string } }>(`/${RESOURCE}/${user.id}/${action}`, { method: 'POST', body });
        warning = answer?.data?.renewalWarning;
      }
      notify(warning ?? s.done, { type: warning ? 'warning' : 'success', autoHideDuration: warning ? 12000 : undefined });
      refresh();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{s.title}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Typography variant="body2">{s.body}</Typography>
        {action === 'suspend' && (
          <RadioGroup value={mode} onChange={(e) => setMode(e.target.value as 'until' | 'indefinite')} sx={{ mt: 2 }}>
            <Stack direction="row" alignItems="center" spacing={2}>
              <FormControlLabel value="until" control={<Radio size="small" />} label="Until" />
              <MuiTextField
                type="date"
                size="small"
                value={until}
                onChange={(e) => setUntil(e.target.value)}
                disabled={mode !== 'until'}
                inputProps={{ min: today }}
                helperText={`That day included (${TIME_ZONE}); they can sign in again the day after.`}
              />
            </Stack>
            <FormControlLabel value="indefinite" control={<Radio size="small" />} label="Until an admin reactivates the account" />
          </RadioGroup>
        )}
        {renews && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              This user has {renews.plan ?? 'a subscription'}{renews.amount ? ` (${renews.amount} ${renews.currency})` : ''}{renews.periodEnd ? `, next charge ${fmtDate(renews.periodEnd)}` : ''}
            </Typography>
            <Typography variant="body2" color="text.secondary">While suspended they cannot turn the renewal off themselves.</Typography>
            <RadioGroup value={renewal} onChange={(e) => setChosen(e.target.value as 'off' | 'keep')}>
              <FormControlLabel value="off" control={<Radio size="small" />} label="Turn renewal off: paid time stays, nothing more is charged" />
              <FormControlLabel value="keep" control={<Radio size="small" />} label={`Keep renewal on: they are charged again${renews.periodEnd ? ` on ${fmtDate(renews.periodEnd)}` : ''}`} />
            </RadioGroup>
            <Typography variant="body2" color="text.secondary">Reactivating later does not turn it on again; the user can.</Typography>
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <MuiButton onClick={onClose} disabled={saving}>Cancel</MuiButton>
        <MuiButton variant="contained" color={s.color} onClick={run} disabled={saving || (action === 'suspend' && mode === 'until' && !until)}>{s.confirm}</MuiButton>
      </DialogActions>
    </Dialog>
  );
}

/** One row of the "Sign-in & access" section: what it does, and its button. */
function ActionRow({ title, text, button }: { title: string; text: ReactNode; button: ReactNode }) {
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={1}>
      <Box>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{title}</Typography>
        <Typography variant="body2" color="text.secondary">{text}</Typography>
      </Box>
      <Box sx={{ alignSelf: 'flex-start', whiteSpace: 'nowrap' }}>{button}</Box>
    </Stack>
  );
}

// ------------------------------------------------------------------ detail page

const dash = (v: unknown) => (v === null || v === undefined || v === '' ? <Muted>—</Muted> : String(v));
const yesNo = (v: unknown) => (v ? 'Yes' : 'No');
const METHOD: Record<string, string> = { password: 'Email and password', google: 'Google' };

function suspensionText(r: Rec) {
  const s = r.suspension;
  if (!s) return null;
  if (s.kind === 'until') return `Suspended until ${fmtDate(s.until)} (that day included, ${TIME_ZONE}). They can sign in again the day after.`;
  if (s.kind === 'blocked') return 'Blocked in the old admin panel. Reactivate to let them sign in again.';
  return 'Suspended until an admin reactivates the account.';
}

function AppUserDetails() {
  const r = useRecordContext<Rec>();
  const { canAccess: canManage } = useCanAccess({ action: 'edit', resource: RESOURCE });
  const [action, setAction] = useState<Action | null>(null);
  if (!r) return null;
  const deleted = r.state === 'deleted';
  const suspended = r.state === 'suspended';
  const manage = canManage && !deleted;
  const btn = (a: Action, label: string, color: 'primary' | 'warning' | 'error' = 'primary', disabled = false) => (
    <MuiButton variant="outlined" size="small" color={color} disabled={disabled} onClick={() => setAction(a)}>{label}</MuiButton>
  );

  return (
    <Box sx={{ maxWidth: 1000 }}>
      <DetailHeader
        crumb={{ label: 'App Users', to: `/${RESOURCE}` }}
        id={r.id}
        title={r.userName || r.email}
        badges={
          <>
            <StateBadge state={stateBadge(r)} />
            <Chip size="small" variant="outlined" label={roleName(r)} sx={{ height: 22 }} />
            {r.premium && <PremiumChip />}
          </>
        }
        note={r.userName ? r.email : undefined}
        actions={manage ? (
          <>
            <EditButton variant="contained" />
            {suspended ? btn('reactivate', 'Reactivate') : btn('suspend', 'Suspend', 'warning')}
            {btn('delete', 'Delete', 'error')}
          </>
        ) : undefined}
      />
      {deleted && <Alert severity="info" sx={{ mb: 2 }}>This account was deleted: its personal data was removed and it can never sign in again. Its history stays, without a name.</Alert>}
      {suspended && <Alert severity="warning" sx={{ mb: 2 }}>{suspensionText(r)}</Alert>}
      {r.state === 'unverified' && <Alert severity="warning" sx={{ mb: 2 }}>The email is not verified yet, so they cannot sign in. If they lost the email, resend it below.</Alert>}

      <Section title="Account">
        <Facts
          items={[
            ['Email', r.email],
            ['Email verified', yesNo(r.activated)],
            ['Role', roleName(r)],
            ['App language', r.appLanguage?.name ?? <Muted>—</Muted>],
            ['Signs in with', r.signInMethods?.length ? r.signInMethods.map((m: string) => METHOD[m] ?? m).join(', ') : <Muted>—</Muted>],
            ['Signed in on', `${r.activeSessions} device${r.activeSessions === 1 ? '' : 's'} now`],
            ['Last sign-in', r.lastSignInAt ? fmtDateTime(r.lastSignInAt) : <Muted>Never</Muted>],
            ['Sign-ins', Number(r.loginCount ?? 0).toLocaleString()],
            ['Joined', fmtDateTime(r.createdAt)],
            ['Started as a guest', yesNo(r.joinedAsGuest)],
          ]}
        />
      </Section>

      <Section title="Profile" subtitle={r.hasProfile ? undefined : 'This user has not completed the sign-up profile yet.'}>
        <Facts
          items={[
            ['User name', dash(r.userName)],
            ['Name', dash([r.firstName, r.lastName].filter(Boolean).join(' '))],
            ['Phone', dash(r.phone)],
            ['Parent phone', dash(r.parentPhone)],
            ['Parent email', r.parentEmail ? `${r.parentEmail}${r.parentVerified ? ' (confirmed)' : ''}` : <Muted>—</Muted>],
            ['Teacher email', dash(r.teacherEmail)],
            ['Country', r.country?.name ?? <Muted>—</Muted>],
            ['Grade', r.grade?.name ?? <Muted>—</Muted>],
            ['City', r.city?.name ?? <Muted>—</Muted>],
            ['School', r.school?.name ?? <Muted>—</Muted>],
            ['Daily reminders', r.notificationsAllowed ? 'On' : 'Off'],
          ]}
        />
      </Section>

      <Section title="Progress">
        <Facts
          items={[
            ['XP', Number(r.totalXp ?? 0).toLocaleString()],
            ['Plan', r.paymentPremium ? 'Premium (subscription)' : r.learningPremium ? 'Premium (1,000+ XP)' : 'Free'],
            ['Current streak', `${r.currentStreak} day${r.currentStreak === 1 ? '' : 's'}`],
            ['Goals', `${r.dailyGoal} lesson${r.dailyGoal === 1 ? '' : 's'} a day · ${r.streakGoal}-day streak`],
          ]}
        />
      </Section>

      {manage && (
        <Section title="Sign-in & access" subtitle="Help with signing in. Every action asks for confirmation first.">
          <Stack spacing={2}>
            {r.activated ? (
              <ActionRow
                title="Password"
                text={suspended ? 'Reactivate the account first.' : 'Email a link to choose a new password (also how Google-only accounts set one).'}
                button={btn('password_reset', 'Send reset link', 'primary', suspended)}
              />
            ) : (
              <ActionRow
                title="Email verification"
                text={suspended ? 'Reactivate the account first.' : 'Email a new verification link, if the first one was lost or expired.'}
                button={btn('resend_verification', 'Resend email', 'primary', suspended)}
              />
            )}
            <ActionRow
              title="Sessions"
              text={r.activeSessions ? `Signed in on ${r.activeSessions} device${r.activeSessions === 1 ? '' : 's'}. Sign them out if a device was lost or shared.` : 'Not signed in on any device.'}
              button={btn('sign_out', 'Sign out everywhere', 'warning', !r.activeSessions)}
            />
          </Stack>
        </Section>
      )}

      <Section title="Record">
        <Facts items={[['ID', `#${r.id}`], ['Last updated', fmtDateTime(r.updatedAt)]]} />
      </Section>
      {action && <ActionDialog user={r} action={action} onClose={() => setAction(null)} />}
    </Box>
  );
}

export function AppUserShow() {
  return (
    <Show component="div" actions={false} title="App user">
      <AppUserDetails />
    </Show>
  );
}

// ------------------------------------------------------------------ edit

const TEXT = (max: number) => [maxLength(max, `At most ${max} characters`)];

/** Country → grade, city → school: the choices follow the country and city above them. */
function PlaceInputs() {
  const countryId = useWatch({ name: 'countryId' });
  const cityId = useWatch({ name: 'cityId' });
  return (
    <>
      <ReferenceInput source="countryId" reference="countries" perPage={300} sort={{ field: 'name', order: 'ASC' }}>
        <AutocompleteInput label="Country" optionText="name" filterToQuery={(q: string) => ({ q })} validate={required('Choose a country')} fullWidth />
      </ReferenceInput>
      <DependentSelect
        source="gradeId"
        label="Grade"
        deps={[countryId]}
        ready={!!countryId}
        waitText="Choose the country first"
        load={async () => toOptions(await fetchAll('grades', { countryId }))}
        validate={required('Choose a grade of the country')}
      />
      <DependentSelect
        source="cityId"
        label="City (optional)"
        deps={[countryId]}
        ready={!!countryId}
        waitText="Choose the country first"
        load={async () => toOptions(await fetchAll('cities', { countryId }, 20000))}
      />
      <DependentSelect
        source="schoolId"
        label="School (optional)"
        deps={[cityId]}
        ready={!!cityId}
        waitText="Choose the city first"
        load={async () => toOptions(await fetchAll('schools', { cityId }, 5000))}
      />
    </>
  );
}

function AppUserEditForm() {
  const r = useRecordContext<Rec>();
  const roles = useAppRoles();
  const languages = useAll('languages');
  if (!r) return null;
  if (r.state === 'deleted') return <Navigate to={`/${RESOURCE}/${r.id}/show`} replace />;
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/${RESOURCE}/${r.id}/show`} />} sx={{ p: 0 }}>
      <FormColumn>
        <Section title="Account" subtitle="Changing the email signs the user out of every device; they sign in with the new email. Check it is theirs: no confirmation email is sent.">
          <TextInput source="email" label="Login email" type="email" validate={[required('Enter an email address'), emailFormat('Enter a valid email address'), maxLength(60, 'At most 60 characters')]} fullWidth />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <SelectInput source="roleId" label="Role" choices={roles} validate={required()} sx={{ minWidth: 220 }} />
            <SelectInput source="appLanguageId" label="App language" choices={toOptions(languages ?? [])} validate={required()} sx={{ minWidth: 220 }} />
          </Stack>
        </Section>
        {r.hasProfile ? (
          <>
            <Section title="Profile" subtitle="The same rules as Edit account in the app. Only the fields you change are checked.">
              <TextInput source="userName" label="User name" helperText="2-20 characters, unique. Shown on leaderboards." validate={[required('Enter a user name'), ...TEXT(20)]} fullWidth />
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextInput source="firstName" label="First name" validate={TEXT(20)} fullWidth />
                <TextInput source="lastName" label="Last name" validate={TEXT(20)} fullWidth />
              </Stack>
              <TextInput source="phone" label="Phone" helperText="International form, e.g. +40712345678" validate={TEXT(20)} fullWidth />
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextInput source="parentPhone" label="Parent phone" validate={TEXT(20)} fullWidth />
                <TextInput source="parentEmail" label="Parent email" type="email" validate={[emailFormat('Enter a valid email address'), ...TEXT(60)]} fullWidth />
              </Stack>
              <Typography variant="caption" color="text.secondary">A new parent phone or email needs the parent's confirmation again.</Typography>
              <TextInput source="teacherEmail" label="Teacher email" type="email" validate={[emailFormat('Enter a valid email address'), ...TEXT(60)]} fullWidth sx={{ mt: 1 }} />
            </Section>
            <Section title="School" subtitle="The grade, city and school must belong to the country (and the school to the city).">
              <PlaceInputs />
            </Section>
          </>
        ) : (
          <Alert severity="info" sx={{ mb: 2 }}>This user has not completed the sign-up profile yet, so only the account can be edited.</Alert>
        )}
      </FormColumn>
    </SimpleForm>
  );
}

/** Only the editable fields go to the server; a field left empty is cleared. */
const toPayload = (d: Rec) => Object.fromEntries(EDIT_FIELDS.filter((k) => k in d).map((k) => [k, d[k] === '' ? null : d[k]]));

export function AppUserEdit() {
  const { id } = useParams();
  const notify = useNotify();
  const redirect = useRedirect();
  if (!id) return <Navigate to={`/${RESOURCE}`} replace />;
  return (
    <Edit
      mutationMode="pessimistic"
      component="div"
      actions={false}
      title="Edit app user"
      transform={toPayload}
      mutationOptions={{
        onSuccess: (data: Rec) => {
          notify(data.changed?.length ? 'Changes saved.' : 'Nothing changed.', { type: 'success' });
          redirect('show', RESOURCE, data.id);
        },
      }}
    >
      <AppUserEditForm />
    </Edit>
  );
}
