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
import { TranslationPage } from './translation/TranslationPage';
import { LessonsPage } from './lessons/LessonsPage';
import { AdminUserCreate, AdminUserEdit, AdminUserList, AdminUserShow } from './resources/adminUsers';
import { RoleList } from './resources/roles';
import { AccountPage } from './resources/account';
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
import { CityCreate, CityEdit, CityList, CityShow, SchoolCreate, SchoolEdit, SchoolList, SchoolShow } from './resources/general/places';
import { LanguageCreate, LanguageEdit, LanguageList, LanguageShow } from './resources/general/languages';
import { FeedbackList, InboxShow, ProblemReportList, RatingList } from './resources/general/feedback';
import {
  AboutUsCreate, AboutUsEdit, AboutUsList, AboutUsShow, AuthorsCreate, AuthorsEdit, AuthorsList, AuthorsShow, TermsCreate, TermsEdit, TermsList, TermsShow,
} from './resources/general/legal';

const CUSTOM_PAGES: Record<string, object> = {
  // Cities & Schools, Languages, Student Feedback, Legal & About. Problem reports and feedback keep
  // the generic create / edit forms; ratings are read-only.
  cities: { list: CityList, show: CityShow, create: CityCreate, edit: CityEdit },
  schools: { list: SchoolList, show: SchoolShow, create: SchoolCreate, edit: SchoolEdit },
  languages: { list: LanguageList, show: LanguageShow, create: LanguageCreate, edit: LanguageEdit },
  report_problems: { list: ProblemReportList, show: InboxShow },
  feedback: { list: FeedbackList, show: InboxShow },
  ratings: { list: RatingList, show: InboxShow },
  terms_and_conditions: { list: TermsList, show: TermsShow, create: TermsCreate, edit: TermsEdit },
  authors_and_contributors: { list: AuthorsList, show: AuthorsShow, create: AuthorsCreate, edit: AuthorsEdit },
  about_us: { list: AboutUsList, show: AboutUsShow, create: AboutUsCreate, edit: AboutUsEdit },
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
        <Route path="/lessons" element={<LessonsPage />} />
        <Route path="/translation" element={<TranslationPage />} />
        <Route path="/micro-lessons" element={<MicroLessonSearch />} />
        <Route path="/analytics/:page" element={<AnalyticsPage />} />
        <Route path="/account" element={<AccountPage />} />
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
        options={{ label: 'Roles' }}
        icon={BadgeIcon}
        list={RoleList}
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
