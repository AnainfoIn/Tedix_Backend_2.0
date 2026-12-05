import { Alert, Autocomplete, Box, Chip, Stack, TextField as MuiTextField, Typography } from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import {
  Create, Datagrid, Edit, EditButton, FunctionField, List, SearchInput, Show, SimpleForm, TextInput, maxLength, minLength, regex, required,
  useInput, useRecordContext,
} from 'react-admin';
import { useFormContext, useWatch } from 'react-hook-form';
import { apiFetch } from '../../api';
import { DetailHeader, EmptyState, Facts, FormButtons, FormColumn, ListToolbar, Rec, SafeDelete, Section, fetchAll, fmtDateTime } from '../leadership/shared';

/**
 * Languages: the app's language choices, the language of each About Us page, and the languages
 * admin content (micro lessons, exercises) is written and translated in. Deleting one that is in
 * use is blocked by the API; its About Us page is deleted with it, as in Rails.
 */

type Usage = Record<string, number>;
const USAGE_LABELS: Array<[string, string]> = [
  ['students', 'Students using it as app language'],
  ['aboutUs', 'About Us page'],
  ['exercisesWritten', 'Exercises written in it'],
  ['exerciseTranslations', 'Exercise translations'],
  ['optionTranslations', 'Answer option translations'],
  ['contentWritten', 'Content written in it'],
  ['contentTranslations', 'Content translations'],
  ['contentLanguages', 'Content languages (Rails)'],
  ['nameTranslations', 'Language name translations'],
  ['contents', 'Contents'],
];
/** Usage that blocks deleting: everything except the About Us page, which is deleted with the language. */
const BLOCKING = USAGE_LABELS.map(([k]) => k).filter((k) => k !== 'aboutUs');

function useUsage() {
  const [usage, setUsage] = useState<Record<string, Usage> | null>(null);
  useEffect(() => {
    apiFetch<{ data: Record<string, Usage> }>('/languages/usage').then((r) => setUsage(r.data)).catch(() => setUsage({}));
  }, []);
  return usage;
}

export function LanguageList() {
  return (
    <List
      filters={[<SearchInput key="q" source="q" alwaysOn placeholder="Search by name or code" />]}
      actions={<ListToolbar createLabel="New language" />}
      sort={{ field: 'id', order: 'ASC' }}
      title="Languages"
      empty={<EmptyState title="No languages yet" text="Languages are the app's language options, and the languages content is written and translated in." createLabel="Add the first language" />}
    >
      <Datagrid rowClick="show" bulkActionButtons={false}>
        <FunctionField label="Language" sortBy="name" render={(r: Rec) => (
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography sx={{ fontSize: 20, lineHeight: 1 }}>{r.emojiFlag}</Typography>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>
          </Stack>
        )} />
        <FunctionField label="Code" sortBy="languageCode" render={(r: Rec) => <Chip size="small" label={r.languageCode} variant="outlined" />} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

function blockedReason(u?: Usage | null) {
  if (!u) return 'Checking where it is used…';
  const used = USAGE_LABELS.filter(([k]) => BLOCKING.includes(k) && (u[k] ?? 0) > 0).map(([k, label]) => `${label.toLowerCase()} (${u[k]})`);
  return used.length ? `In use: ${used.join(', ')}.` : null;
}

function LanguageDetails() {
  const r = useRecordContext<Rec>();
  const usage = useUsage();
  if (!r) return null;
  const u = usage?.[r.id];
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Languages', to: '/languages' }}
        id={r.id}
        title={<>{r.emojiFlag} {r.name}</>}
        badges={<Chip size="small" label={r.languageCode} variant="outlined" />}
        actions={
          <>
            <EditButton variant="contained" />
            <SafeDelete
              blockedReason={usage === null ? 'Checking where it is used…' : blockedReason(u)}
              confirmTitle={`Delete ${r.name}?`}
              confirmContent={u?.aboutUs ? 'Its About Us page is deleted too. Nothing else uses this language.' : 'Nothing uses this language.'}
            />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title="Record">
          <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
        </Section>
      </Box>
    </Box>
  );
}

const FLAG = /^[\u{1F1E6}-\u{1F1FF}]{2}$/u;

function CodeWarning() {
  const r = useRecordContext<Rec>();
  const usage = useUsage();
  const code = useWatch({ name: 'languageCode' });
  if (!r?.id || !usage) return null;
  const u = usage[r.id];
  const used = u && Object.values(u).some((n) => n > 0);
  if (!used || String(code ?? '').toUpperCase() === r.languageCode) return null;
  return <Alert severity="warning" sx={{ mb: 2 }}>This language is in use. The app and the translation tools recognise languages by their code, so changing {r.languageCode} can affect what students and admins see.</Alert>;
}

/** 🇷🇴 from "RO": a flag emoji is the two regional-indicator letters of the ISO 3166 country code. */
export const flagOf = (alpha2: string) => String.fromCodePoint(...alpha2.toUpperCase().split('').map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
/** "RO" from 🇷🇴; null when it is not a flag. */
const alpha2Of = (flag: string) => (FLAG.test(flag) ? [...flag].map((c) => String.fromCharCode(c.codePointAt(0)! - 0x1f1e6 + 65)).join('') : null);
const REGION_NAMES = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

interface CountryOption { alpha2: string; alpha3: string; name: string; flag: string }

/**
 * Countries as flag options: the standard ISO 3166 list the app already has (Countries), shown
 * with the browser's standard English country names. Entries that are not real ISO countries
 * (a custom "Romania (magyar)" with code RH, say) have no flag and are left out.
 */
function useCountryOptions() {
  const [options, setOptions] = useState<CountryOption[] | null>(null);
  useEffect(() => {
    fetchAll('countries', {}, 400, { field: 'name', order: 'ASC' })
      .then((rows) => {
        const seen = new Set<string>();
        const list: CountryOption[] = [];
        for (const r of rows) {
          const alpha2 = String(r.alpha2 ?? '').toUpperCase();
          const standard = REGION_NAMES?.of(alpha2);
          if (!/^[A-Z]{2}$/.test(alpha2) || seen.has(alpha2) || !standard || standard === alpha2) continue;
          seen.add(alpha2);
          list.push({ alpha2, alpha3: String(r.alpha3 ?? '').toUpperCase(), name: standard, flag: flagOf(alpha2) });
        }
        setOptions(list.sort((x, y) => x.name.localeCompare(y.name)));
      })
      .catch(() => setOptions([]));
  }, []);
  return options;
}

/**
 * Flag dropdown: search a country by name or code, see its flag. Stores the flag emoji (what the
 * app shows). On a new language, picking a country also fills an empty Code with the country's
 * 3-letter code, the convention of the existing languages (ROU, GBR, HUN, DEU).
 */
function FlagPicker() {
  const options = useCountryOptions();
  const { setValue, getValues } = useFormContext();
  const r = useRecordContext<Rec>();
  const { field, fieldState } = useInput({
    source: 'emojiFlag',
    validate: [required('Choose a flag'), (v: unknown) => (FLAG.test(String(v ?? '').trim()) ? undefined : 'Choose a flag from the list')],
  });
  const current = String(field.value ?? '').trim();
  const selected = useMemo(() => {
    const code = alpha2Of(current);
    if (!code) return null;
    return options?.find((o) => o.alpha2 === code) ?? { alpha2: code, alpha3: '', name: REGION_NAMES?.of(code) ?? code, flag: current };
  }, [current, options]);
  return (
    <Autocomplete<CountryOption>
      options={options ?? []}
      loading={options === null}
      value={selected}
      onChange={(_, o) => {
        field.onChange(o ? o.flag : '');
        if (o && !r?.id && !String(getValues('languageCode') ?? '').trim() && /^[A-Z]{3}$/.test(o.alpha3)) {
          setValue('languageCode', o.alpha3, { shouldDirty: true, shouldValidate: true });
        }
      }}
      onBlur={field.onBlur}
      isOptionEqualToValue={(a, b) => a.alpha2 === b.alpha2}
      getOptionLabel={(o) => `${o.flag} ${o.name}`}
      filterOptions={(list, { inputValue }) => {
        const q = inputValue.trim().toLowerCase();
        if (!q) return list;
        // Exact code first (RO, HUN), then names starting with the text, then names containing it.
        const rank = (o: CountryOption) => (o.alpha2.toLowerCase() === q || o.alpha3.toLowerCase() === q ? 0 : o.name.toLowerCase().startsWith(q) ? 1 : o.name.toLowerCase().includes(q) ? 2 : 3);
        return list.filter((o) => rank(o) < 3).sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));
      }}
      renderOption={(props, o) => {
        const { key, ...rest } = props as typeof props & { key: string };
        return (
          <Box component="li" key={key} {...rest} sx={{ display: 'flex', gap: 1.25, alignItems: 'center' }}>
            <Typography component="span" sx={{ fontSize: 22, lineHeight: 1, width: 28 }}>{o.flag}</Typography>
            <Typography component="span" variant="body2" sx={{ flex: 1 }}>{o.name}</Typography>
            <Typography component="span" variant="caption" color="text.secondary">{o.alpha2} · {o.alpha3}</Typography>
          </Box>
        );
      }}
      renderInput={(params) => (
        <MuiTextField
          {...params}
          label="Flag *"
          error={!!fieldState.error && fieldState.isTouched}
          helperText={fieldState.error && fieldState.isTouched ? fieldState.error.message : 'Search a country by name or code, e.g. Romania, HU, DEU'}
          InputProps={{
            ...params.InputProps,
            startAdornment: selected ? <Typography component="span" sx={{ fontSize: 22, lineHeight: 1, pl: 0.5, pr: 0.5 }}>{selected.flag}</Typography> : params.InputProps.startAdornment,
          }}
        />
      )}
      sx={{ maxWidth: 420, mb: 1 }}
    />
  );
}

function LanguageForm() {
  return (
    <FormColumn>
      <Section title="Language" subtitle="Shown in the app's language choice and next to translated content.">
        <CodeWarning />
        <FlagPicker />
        <TextInput source="name" label="Name" validate={[required(), minLength(2), maxLength(20), regex(/^[a-zA-Z ]+$/, 'Letters and spaces only')]} helperText="2–20 letters, unique, e.g. Romanian" fullWidth />
        <TextInput
          source="languageCode"
          label="Code"
          validate={[required(), regex(/^[A-Za-z]{3}$/, 'Exactly 3 letters')]}
          parse={(v: string) => v.toUpperCase()}
          inputProps={{ maxLength: 3, style: { textTransform: 'uppercase' } }}
          helperText="3 letters, unique, as the existing ones: ROU, GBR, HUN, DEU. Picking a flag fills it in when empty."
          sx={{ maxWidth: 240 }}
        />
      </Section>
    </FormColumn>
  );
}

const transform = (d: Rec) => ({ name: d.name, languageCode: String(d.languageCode ?? '').toUpperCase(), emojiFlag: String(d.emojiFlag ?? '').trim() });

export function LanguageCreate() {
  return (
    <Create title="New language" component="div" redirect="show" transform={transform}>
      <SimpleForm toolbar={<FormButtons saveLabel="Create language" cancelTo="/languages" />} sx={{ p: 0 }}>
        <LanguageForm />
      </SimpleForm>
    </Create>
  );
}

function EditForm() {
  const r = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/languages/${r?.id}/show`} />} sx={{ p: 0 }}>
      <LanguageForm />
    </SimpleForm>
  );
}

const Title = ({ prefix }: { prefix: string }) => {
  const r = useRecordContext<Rec>();
  return <span>{prefix}{r ? ` · ${r.name}` : ''}</span>;
};

export function LanguageEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" transform={transform} title={<Title prefix="Edit language" />}>
      <EditForm />
    </Edit>
  );
}

export function LanguageShow() {
  return (
    <Show component="div" actions={false} title={<Title prefix="Language" />}>
      <LanguageDetails />
    </Show>
  );
}
