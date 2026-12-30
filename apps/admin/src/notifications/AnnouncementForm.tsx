import { Alert, Autocomplete, Box, Button, Card, Checkbox, FormControlLabel, Link as MuiLink, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNotify } from 'react-admin';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { dataProvider } from '../dataProvider';
import { ConfirmDialog } from '../resources/leadership/rewardClaims';
import { fmtDateTime, Muted } from '../resources/leadership/shared';
import { fromIstInput, toIstInput } from '../time';
import { Announcement, api, canManage, fieldErrors, plural, SCREENS } from './announcements';
import { PageHead, Preview, Problem } from '../resources/notifications';

interface Values { type: 'news' | 'service'; title: string; text: string; buttonText: string; buttonScreen: string; email: boolean; countries: string[]; cities: string[]; schools: string[]; grades: string[]; premium: '' | 'premium' | 'free'; accounts: Account[] }
interface Account { id: number; email: string }
const EMPTY: Values = { type: 'news', title: '', text: '', buttonText: '', buttonScreen: '', email: false, countries: [], cities: [], schools: [], grades: [], premium: '', accounts: [] };
const bodyOf = ({ accounts, premium, ...v }: Values) => ({ ...v, email: v.type === 'service' && v.email, premium: premium ? [premium] : [], accountIds: accounts.map((a) => a.id) });

export const AnnouncementCreate = () => (canManage() ? <AnnouncementForm saved={null} /> : <Navigate to="/notifications" replace />);

export function AnnouncementEdit() {
  const { id = '' } = useParams();
  const [saved, setSaved] = useState<Announcement | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let current = true;
    setSaved(null);
    api.get(id).then((a) => { if (current) setSaved(a); }).catch((e: unknown) => { if (current) setError(e); });
    return () => { current = false; };
  }, [id]);
  if (error) return <Box sx={{ py: 2 }}><Problem error={error} /></Box>;
  if (!saved) return <Box sx={{ py: 2 }}><Muted>Loading…</Muted></Box>;
  if (!canManage() || (saved.status !== 'draft' && saved.status !== 'scheduled')) return <Navigate to={`/notifications/${id}/show`} replace />;
  return <AnnouncementForm key={saved.id} saved={saved} />;
}

function AnnouncementForm({ saved: first }: { saved: Announcement | null }) {
  const navigate = useNavigate();
  const notify = useNotify();
  const [saved, setSaved] = useState(first);
  const [v, setV] = useState<Values>(() => (first
    ? { type: first.type ?? 'news', title: first.title, text: first.text, buttonText: first.buttonText ?? '', buttonScreen: first.buttonScreen ?? '', email: first.email, countries: first.countries, cities: first.cities, schools: first.schools, grades: first.grades, premium: first.premium.length === 1 ? (first.premium[0] as Values['premium']) : '', accounts: first.accountIds.map((id) => ({ id, email: `Account ${id}` })) }
    : EMPTY));
  const [when, setWhen] = useState<'now' | 'once'>(first?.scheduledAt ? 'once' : 'now');
  const [at, setAt] = useState(toIstInput(first?.scheduledAt));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ announcement: Announcement; students: number } | null>(null);
  const set = <K extends keyof Values>(key: K, value: Values[K]) => { setV((old) => ({ ...old, [key]: value })); setErrors(({ [key]: _gone, ...rest }) => rest); setFailure(null); };
  const err = (key: string) => ({ error: !!errors[key], ...(errors[key] ? { helperText: errors[key].join(' ') } : {}) });
  const students = useAudience(v);
  const countries = useCountries();

  // The emails of accounts that were saved by their number.
  useEffect(() => {
    const ids = first?.accountIds ?? [];
    if (!ids.length) return;
    dataProvider.getMany('app_users', { ids }).then((r) => {
      const known = new Map(r.data.map((u) => [Number(u.id), String(u.email)]));
      setV((old) => ({ ...old, accounts: old.accounts.map((a) => ({ ...a, email: known.get(a.id) ?? a.email })) }));
    }).catch(() => undefined);
  }, [first]);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setErrors({});
    setFailure(null);
    try { await work(); } catch (e) {
      const { base: _base, ...fields } = fieldErrors(e);
      setErrors(fields);
      setFailure(Object.keys(fields).length ? new Error('Check the fields marked in red.') : e);
      window.scrollTo({ top: 0 });
    } finally { setBusy(false); }
  };
  const save = async () => { const a = await api.save(saved?.id ?? null, bodyOf(v)); setSaved(a); return a; };
  const saveDraft = () => attempt(async () => {
    const a = await save();
    notify(a.status === 'scheduled' ? 'Saved. It goes out at the same time.' : 'Saved as a draft. Nothing was sent.', { type: 'success' });
    navigate(`/notifications/${a.id}/show`);
  });
  const test = () => attempt(async () => {
    const a = await save();
    notify((await api.test(a.id)).message, { type: 'success' });
    if (!saved) navigate(`/notifications/${a.id}`, { replace: true });
  });
  const ask = () => attempt(async () => {
    if (when === 'once' && !fromIstInput(at)) { setErrors({ at: ['Choose the day and time'] }); throw new Error('Choose the day and time.'); }
    const a = await save();
    setConfirm({ announcement: a, students: a.students ?? 0 });
  });
  const send = () => attempt(async () => {
    const { announcement, students: seen } = confirm!;
    setConfirm(null);
    const a = await api.send(announcement.id, seen, when === 'once' ? fromIstInput(at) : null);
    notify(a.status === 'scheduled' ? `It goes out ${fmtDateTime(a.scheduledAt)}` : 'It is on its way', { type: 'success' });
    navigate(`/notifications/${a.id}/show`);
  });

  const reach = students === null ? '' : ` ${when === 'once' ? 'for' : 'to'} ${plural(students, 'student')}`;
  return (
    <Box sx={{ py: 2 }}>
      <Typography variant="body2" sx={{ mb: 0.5 }}><MuiLink component={Link} to="/notifications">Announcements</MuiLink></Typography>
      <PageHead title={saved ? 'Edit announcement' : 'New announcement'} sub="A message you write to a group of students. The automatic notifications don’t need this page." />
      {first?.fromOldPage && <Alert severity="info" sx={{ mb: 2 }}>This message was saved in the old page and was never sent. Check it before you send it.</Alert>}
      {!!failure && <Box sx={{ mb: 2 }}><Problem error={failure} /></Box>}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1fr) 330px' }, gap: 2.5, alignItems: 'start' }}>
        <Card sx={{ p: 2.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
            <TextField select size="small" label="Type" value={v.type} onChange={(e) => set('type', e.target.value as Values['type'])} helperText={v.type === 'news' ? 'News reaches only students with Notifications on.' : 'Reaches every student chosen below. Use it for maintenance and downtime.'} error={!!errors.type}>
              <MenuItem value="news">News</MenuItem><MenuItem value="service">Service message</MenuItem>
            </TextField>
            <TextField size="small" label="Title" value={v.title} onChange={(e) => set('title', e.target.value)} slotProps={{ htmlInput: { maxLength: 120 } }} {...err('title')} />
          </Box>
          <TextField size="small" label="Text" value={v.text} onChange={(e) => set('text', e.target.value)} multiline minRows={3} slotProps={{ htmlInput: { maxLength: 1000 } }} helperText={`${v.text.length} of 1,000. Write it in English.`} {...err('text')} />
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
            <TextField size="small" label="Button text (optional)" value={v.buttonText} onChange={(e) => set('buttonText', e.target.value)} slotProps={{ htmlInput: { maxLength: 30 } }} {...err('buttonText')} />
            <TextField select size="small" label="Button opens (optional)" value={v.buttonScreen} onChange={(e) => set('buttonScreen', e.target.value)} {...err('buttonScreen')}>
              <MenuItem value="">No button</MenuItem>{Object.entries(SCREENS).map(([k, label]) => <MenuItem key={k} value={k}>{label}</MenuItem>)}
            </TextField>
          </Box>
          <Typography component="h2" sx={{ fontSize: 16, fontWeight: 700 }}>Who gets it</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
            <Choice label="Countries" values={v.countries} options={countries} onChange={(x) => set('countries', x)} errors={errors.countries} />
            <Choice label="Cities" empty="All cities" values={v.cities} load={{ type: 'cities', q: { country: v.countries } }} onChange={(x) => set('cities', x)} />
            <Choice label="Schools" empty="All schools" values={v.schools} load={{ type: 'schools', q: { country: v.countries, city: v.cities } }} onChange={(x) => set('schools', x)} />
            <Choice label="Grades" empty="All grades" values={v.grades} load={{ type: 'grades', q: { country: v.countries, city: v.cities, school: v.schools } }} onChange={(x) => set('grades', x)} />
            <TextField select size="small" label="Premium" value={v.premium} onChange={(e) => set('premium', e.target.value as Values['premium'])} slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}>
              <MenuItem value="">With and without</MenuItem><MenuItem value="premium">With Premium</MenuItem><MenuItem value="free">Without Premium</MenuItem>
            </TextField>
            <Accounts value={v.accounts} onChange={(x) => set('accounts', x)} />
          </Box>
          <Typography variant="body2" color="text.secondary" sx={{ mt: -1 }}>A student must match every choice. Accounts added by hand get it too. Guests and suspended accounts never do.</Typography>
          <Typography component="h2" sx={{ fontSize: 16, fontWeight: 700 }}>How and when</Typography>
          <Stack direction="row" flexWrap="wrap" sx={{ columnGap: 3 }}>
            <FormControlLabel control={<Checkbox checked disabled />} label="In the app" />
            <FormControlLabel control={<Checkbox checked={v.type === 'service' && v.email} disabled={v.type !== 'service'} onChange={(e) => set('email', e.target.checked)} />} label="Also by email (service messages only)" />
          </Stack>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2 }}>
            <TextField select size="small" label="Send" value={when} onChange={(e) => setWhen(e.target.value as typeof when)}><MenuItem value="now">Now</MenuItem><MenuItem value="once">Once, at a set time</MenuItem></TextField>
            {when === 'once' && <TextField size="small" type="datetime-local" label="Date and time" value={at} onChange={(e) => { setAt(e.target.value); setErrors({}); }} slotProps={{ inputLabel: { shrink: true } }} helperText="India time, as everywhere in Admin." {...err('at')} />}
          </Box>
          <Stack direction="row" flexWrap="wrap" sx={{ gap: 1.25 }}>
            <Button variant="contained" disabled={busy || students === 0} onClick={ask}>{when === 'once' ? 'Schedule' : 'Send'}{reach}</Button>
            <Button variant="outlined" disabled={busy} onClick={saveDraft}>{saved?.status === 'scheduled' ? 'Save, same time' : 'Save as draft'}</Button>
            <Button variant="outlined" disabled={busy} onClick={test}>Send a test to my email</Button>
          </Stack>
          {students === 0 && <Muted>No student matches these choices.</Muted>}
        </Card>
        <Card sx={{ p: 2 }}>
          <Typography component="h2" sx={{ fontSize: 14, fontWeight: 700, mb: 1.25 }}>How students see it</Typography>
          <Preview title={v.title} text={v.text} button={v.buttonScreen ? v.buttonText : null} />
        </Card>
      </Box>
      <ConfirmDialog open={!!confirm} title={when === 'once' ? `Schedule for ${plural(confirm?.students ?? 0, 'student')}?` : `Send to ${plural(confirm?.students ?? 0, 'student')} now?`} confirmLabel={when === 'once' ? 'Schedule' : 'Send now'} busy={busy} onClose={() => setConfirm(null)} onConfirm={send}>
        <b>{confirm?.announcement.title}</b><br />{confirm?.announcement.audienceText}<br />{confirm?.announcement.email ? 'In the app and by email.' : 'In the app.'} {when === 'once' ? `It goes out ${fmtDateTime(fromIstInput(at))}. Until then you can change or cancel it.` : 'After sending, the text can’t be changed.'}
      </ConfirmDialog>
    </Box>
  );
}

/** How many students the form reaches now, asked shortly after the last change. null: not known. */
function useAudience(v: Values): number | null {
  const [students, setStudents] = useState<number | null>(null);
  const { type, countries, cities, schools, grades, premium, accounts } = v;
  const key = JSON.stringify([type, countries, cities, schools, grades, premium, accounts.map((a) => a.id)]);
  useEffect(() => {
    if (!countries.length && !accounts.length) { setStudents(null); return undefined; }
    let current = true;
    const t = setTimeout(() => { api.audience(bodyOf(v)).then((r) => { if (current) setStudents(r.students); }).catch(() => { if (current) setStudents(null); }); }, 350);
    return () => { current = false; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return students;
}

function useCountries(): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => { dataProvider.getList('countries', { filter: {}, pagination: { page: 1, perPage: 200 }, sort: { field: 'name', order: 'ASC' } }).then((r) => setNames(r.data.map((c) => String(c.name)))).catch(() => undefined); }, []);
  return names;
}

/** Several values of a list. `load`: the values students in the chosen countries (cities, schools) have. */
function Choice({ label, empty, values, options, load, onChange, errors }: { label: string; empty?: string; values: string[]; options?: string[]; load?: { type: string; q: Record<string, string[]> }; onChange: (v: string[]) => void; errors?: string[] }) {
  const [loaded, setLoaded] = useState<string[]>([]);
  const waiting = !!load && !load.q.country.length;
  const key = load ? JSON.stringify(load) : '';
  useEffect(() => {
    if (!load || waiting) { setLoaded([]); return undefined; }
    let current = true;
    api.options(load.type, load.q).then((r) => { if (current) setLoaded(r); }).catch(() => { if (current) setLoaded([]); });
    return () => { current = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  // What was chosen stays choosable, also when no student has it any more.
  const all = useMemo(() => [...new Set([...(options ?? loaded), ...values])], [options, loaded, values]);
  return (
    <Autocomplete
      multiple size="small" disableCloseOnSelect options={all} value={values} disabled={waiting && !values.length} onChange={(_, x) => onChange(x)}
      renderInput={(p) => <TextField {...p} label={label} placeholder={values.length ? '' : (empty ?? 'Choose')} error={!!errors} helperText={errors?.join(' ') ?? (waiting ? 'Choose the country first.' : '')} InputLabelProps={{ ...p.InputLabelProps, shrink: true }} />}
    />
  );
}

function Accounts({ value, onChange }: { value: Account[]; onChange: (v: Account[]) => void }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<Account[]>([]);
  const last = useRef('');
  useEffect(() => {
    const q = text.trim();
    last.current = q;
    if (q.length < 2) { setFound([]); return undefined; }
    const t = setTimeout(() => {
      dataProvider.getList('app_users', { filter: { q }, pagination: { page: 1, perPage: 20 }, sort: { field: 'id', order: 'DESC' } })
        .then((r) => { if (last.current === q) setFound(r.data.map((u) => ({ id: Number(u.id), email: String(u.email ?? `Account ${u.id}`) }))); }).catch(() => undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [text]);
  return (
    <Autocomplete
      multiple size="small" options={[...found, ...value.filter((a) => !found.some((f) => f.id === a.id))]} value={value} getOptionLabel={(a) => a.email} getOptionKey={(a) => a.id} isOptionEqualToValue={(a, b) => a.id === b.id} filterOptions={(o) => o} filterSelectedOptions
      inputValue={text} onInputChange={(_, x) => setText(x)} onChange={(_, x) => onChange(x)} noOptionsText={text.trim().length < 2 ? 'Type an email address' : "No account found"}
      renderInput={(p) => <TextField {...p} label="Single accounts (optional)" placeholder={value.length ? '' : 'Search by email'} InputLabelProps={{ ...p.InputLabelProps, shrink: true }} />}
    />
  );
}
