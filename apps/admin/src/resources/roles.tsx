import { Alert, Box, Typography } from '@mui/material';
import { Datagrid, FunctionField, List, Pagination } from 'react-admin';
import { Link } from 'react-router-dom';
import { Rec, StateBadge } from './leadership/shared';

/**
 * Roles: the three fixed roles (Admin, Teacher, Student). Read-only: the app and both backends
 * look roles up by name, so they can't be added, renamed or deleted here.
 */

const KIND: Record<string, { label: string; tone: 'info' | 'neutral' | 'draft' }> = {
  admin: { label: 'Admin panel', tone: 'info' },
  app: { label: 'App', tone: 'neutral' },
  other: { label: 'Not used', tone: 'draft' },
};

function Usage({ r }: { r: Rec }) {
  if (r.kind === 'admin') {
    return <Link to="/admin_users" onClick={(e) => e.stopPropagation()}>{`${Number(r.adminUsersCount ?? 0).toLocaleString()} admin${r.adminUsersCount === 1 ? '' : 's'}`}</Link>;
  }
  const accounts = Number(r.accountsCount ?? 0);
  return <>{accounts ? `${accounts.toLocaleString()} account${accounts === 1 ? '' : 's'}` : 'None yet'}</>;
}

export function RoleList() {
  return (
    <Box>
      <Alert severity="info" sx={{ mt: 2, mb: 1, maxWidth: 900 }}>
        Roles are fixed. <b>Admin</b> is for people who sign in to this panel; <b>Teacher</b> and <b>Student</b> are the app accounts, chosen at sign-up.
      </Alert>
      <List title="Roles" actions={false} sort={{ field: 'id', order: 'ASC' }} perPage={25} pagination={<Pagination rowsPerPageOptions={[25]} />} disableSyncWithLocation>
        <Datagrid bulkActionButtons={false} rowClick={false}>
          <FunctionField label="Role" render={(r: Rec) => <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>} sortable={false} />
          <FunctionField label="Used in" sortable={false} render={(r: Rec) => <StateBadge state={{ key: r.kind, ...(KIND[r.kind] ?? KIND.other) }} />} />
          <FunctionField label="What it is for" sortable={false} render={(r: Rec) => <Typography variant="body2" color="text.secondary">{r.description}</Typography>} />
          <FunctionField label="Users" sortable={false} render={(r: Rec) => <Usage r={r} />} />
        </Datagrid>
      </List>
    </Box>
  );
}
