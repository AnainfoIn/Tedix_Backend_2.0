import AdminPanelSettingsIcon from '@mui/icons-material/AdminPanelSettings';
import BadgeIcon from '@mui/icons-material/Badge';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import ListAltIcon from '@mui/icons-material/ListAlt';
import PublicIcon from '@mui/icons-material/Public';
import { Navigate, Route } from 'react-router-dom';
import { AnalyticsPage } from './analytics/AnalyticsPage';
import { ContentDashboard } from './dashboard/ContentDashboard';
import NotificationsIcon from '@mui/icons-material/Notifications';
import { NotificationCreate, NotificationEdit, NotificationList, NotificationShow } from './resources/notifications';
import { Admin, CustomRoutes, Layout, LayoutProps, Resource } from 'react-admin';
import { authProvider } from './authProvider';
import { CurriculumPage } from './curriculum/CurriculumPage';
import { TopBar } from './curriculum/TopBar';
import { lightTheme } from './theme';
import { LEVEL_ORDER, LEVELS } from './contents/levels';
import { CONTENT_PAGES } from './contents/pages';
const HomeRedirect = () => <Navigate to="/dashboard" replace />;
import { dataProvider } from './dataProvider';
import { LoginPage } from './LoginPage';
import { AppMenu, RESOURCE_LABELS } from './Menu';
import { RESOURCES } from '../../api/src/admin/records/defs';
import { pagesFor } from './records/pages';
import { MicroLessonShow } from './workspace/MicroLessonWorkspace';
import { ReviewPage } from './workspace/ReviewPage';
import { MicroLessonSearch } from './curriculum/MicroLessonSearch';
import { AdminUserCreate, AdminUserEdit, AdminUserList, AdminUserShow } from './resources/adminUsers';
import { RoleEdit, RoleList, RoleShow } from './resources/roles';
import { CampaignCreate, CampaignEdit, CampaignList, CampaignShow } from './resources/leadership/campaigns';
import { SponsorCreate, SponsorEdit, SponsorList, SponsorShow } from './resources/leadership/sponsors';
import { WeeklyChallengeCreate, WeeklyChallengeEdit, WeeklyChallengeList, WeeklyChallengeShow } from './resources/leadership/weeklyChallenges';
import { TipCompetitionCreate, TipCompetitionEdit, TipCompetitionList, TipCompetitionShow } from './resources/leadership/tipCompetitions';
import { MonthlyRewardCreate, MonthlyRewardEdit, MonthlyRewardList, MonthlyRewardShow } from './resources/leadership/monthlyRewards';
import {
  ShadowCategoryCreate, ShadowCategoryEdit, ShadowCategoryList, ShadowCategoryShow, ShadowCreate, ShadowEdit, ShadowList, ShadowShow,
  ShieldCreate, ShieldEdit, ShieldList, ShieldShow,
} from './resources/leadership/shields';
import { RewardGiftCreate, RewardGiftEdit, RewardGiftList, RewardGiftShow } from './resources/leadership/rewardGifts';

/** Hand-built pages that replace the generic ones for these resources. */
const CUSTOM_PAGES: Record<string, object> = {
  campaigns: { list: CampaignList, show: CampaignShow, create: CampaignCreate, edit: CampaignEdit },
  sponsors: { list: SponsorList, show: SponsorShow, create: SponsorCreate, edit: SponsorEdit },
  weekly_challenges: { list: WeeklyChallengeList, show: WeeklyChallengeShow, create: WeeklyChallengeCreate, edit: WeeklyChallengeEdit },
  tip_competitions: { list: TipCompetitionList, show: TipCompetitionShow, create: TipCompetitionCreate, edit: TipCompetitionEdit },
  monthly_reward_configs: { list: MonthlyRewardList, show: MonthlyRewardShow, create: MonthlyRewardCreate, edit: MonthlyRewardEdit },
  shields: { list: ShieldList, show: ShieldShow, create: ShieldCreate, edit: ShieldEdit },
  shadow_categories: { list: ShadowCategoryList, show: ShadowCategoryShow, create: ShadowCategoryCreate, edit: ShadowCategoryEdit },
  shadows: { list: ShadowList, show: ShadowShow, create: ShadowCreate, edit: ShadowEdit },
  reward_gifts: { list: RewardGiftList, show: RewardGiftShow, create: RewardGiftCreate, edit: RewardGiftEdit },
};

const AppLayout = (props: LayoutProps) => <Layout {...props} menu={AppMenu} appBar={TopBar} />;

/**
 * Tedix admin panel. Each module migrated from ActiveAdmin adds its <Resource> here.
 * Served at /admin (see vite.config.ts `base`) with hash routes, e.g. /admin/#/roles.
 */
export function App() {
  return (
    <Admin
      title="Tedix Admin"
      authProvider={authProvider}
      dataProvider={dataProvider}
      loginPage={LoginPage}
      dashboard={HomeRedirect}
      layout={AppLayout}
      theme={lightTheme}
      darkTheme={null}
      requireAuth
      disableTelemetry
    >
      <CustomRoutes>
        <Route path="/dashboard" element={<ContentDashboard />} />
        <Route path="/curriculum" element={<CurriculumPage />} />
        <Route path="/contents" element={<Navigate to="/curriculum" replace />} />
        <Route path="/micro_lessons/:id/review" element={<ReviewPage />} />
        <Route path="/micro-lessons" element={<MicroLessonSearch />} />
        <Route path="/analytics/:page" element={<AnalyticsPage />} />
      </CustomRoutes>
      {LEVEL_ORDER.map((key) => (
        <Resource
          key={key}
          name={key}
          options={{ label: LEVELS[key].plural }}
          icon={key === 'countries' ? PublicIcon : FolderOpenIcon}
          {...CONTENT_PAGES[key]}
          recordRepresentation="name"
        />
      ))}
      <Resource
        name="admin_users"
        options={{ label: 'Admin Users' }}
        icon={AdminPanelSettingsIcon}
        list={AdminUserList}
        show={AdminUserShow}
        create={AdminUserCreate}
        edit={AdminUserEdit}
        recordRepresentation="email"
      />
      <Resource
        name="roles"
        icon={BadgeIcon}
        list={RoleList}
        show={RoleShow}
        edit={RoleEdit}
        recordRepresentation="name"
      />
      <Resource
        name="notifications"
        icon={NotificationsIcon}
        list={NotificationList}
        show={NotificationShow}
        create={NotificationCreate}
        edit={NotificationEdit}
      />
      {RESOURCES.map((def) => (
        <Resource
          key={def.key}
          name={def.key}
          options={{ label: RESOURCE_LABELS[def.key] ?? def.label }}
          icon={ListAltIcon}
          {...pagesFor(def)}
          {...(def.key === 'micro_lessons' ? { show: MicroLessonShow } : {})}
          {...(CUSTOM_PAGES[def.key] ?? {})}
          recordRepresentation={def.representation ?? 'id'}
        />
      ))}
    </Admin>
  );
}
