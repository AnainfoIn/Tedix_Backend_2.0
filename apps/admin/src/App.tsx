import AdminPanelSettingsIcon from '@mui/icons-material/AdminPanelSettings';
import BadgeIcon from '@mui/icons-material/Badge';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import ListAltIcon from '@mui/icons-material/ListAlt';
import PublicIcon from '@mui/icons-material/Public';
import { Navigate, Route } from 'react-router-dom';
import { ContentDashboard } from './dashboard/ContentDashboard';
import CampaignIcon from '@mui/icons-material/Campaign';
import { Admin, CustomRoutes, Layout, LayoutProps, Resource } from 'react-admin';
import { lazyPage } from './lazyPage';
import { authProvider } from './authProvider';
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
import { AdminUserCreate, AdminUserEdit, AdminUserList, AdminUserShow } from './resources/adminUsers';
import { RoleList } from './resources/roles';
import {
  ShadowCategoryEdit, ShadowCategoryList, ShadowCategoryShow, ShadowEdit, ShadowList, ShadowShow, ShieldEdit, ShieldList, ShieldShow,
} from './resources/leadership/shields';
import { AccessoryCreate, AccessoryEdit, AccessoryList, AccessoryShow } from './resources/leadership/bananaRewards';
import { RewardGiftCreate, RewardGiftEdit, RewardGiftList, RewardGiftShow } from './resources/leadership/rewardGifts';

/** Hand-built pages that replace the generic ones for these resources. */
import { CityCreate, CityEdit, CityList, CityShow, SchoolCreate, SchoolEdit, SchoolList, SchoolShow } from './resources/general/places';
import { LanguageCreate, LanguageEdit, LanguageList, LanguageShow } from './resources/general/languages';
import { FeedbackList, InboxShow, ProblemReportList, RatingList, ShareList } from './resources/general/feedback';
import {
  AboutUsCreate, AboutUsEdit, AboutUsList, AboutUsShow, AuthorsCreate, AuthorsEdit, AuthorsList, AuthorsShow, TermsCreate, TermsEdit, TermsList, TermsShow,
} from './resources/general/legal';

/**
 * Pages loaded when first opened (their own JavaScript files), so the panel starts with the code of the Dashboard and
 * the menu only: the curriculum screens, the micro lesson workspace (editors, LaTeX), analytics and the competition forms.
 */
const AnalyticsPage = lazyPage(() => import('./analytics/AnalyticsPage').then((m) => m.AnalyticsPage));
const CurriculumPage = lazyPage(() => import('./curriculum/CurriculumPage').then((m) => m.CurriculumPage));
const MicroLessonShow = lazyPage(() => import('./workspace/MicroLessonWorkspace').then((m) => m.MicroLessonShow));
const ReviewPage = lazyPage(() => import('./workspace/ReviewPage').then((m) => m.ReviewPage));
const MicroLessonSearch = lazyPage(() => import('./curriculum/MicroLessonSearch').then((m) => m.MicroLessonSearch));
const TranslationPage = lazyPage(() => import('./translation/TranslationPage').then((m) => m.TranslationPage));
const LessonsPage = lazyPage(() => import('./lessons/LessonsPage').then((m) => m.LessonsPage));
const CataloguePage = lazyPage(() => import('./billing/CataloguePage').then((m) => m.CataloguePage));
const SubscribersPage = lazyPage(() => import('./billing/SubscribersPage').then((m) => m.SubscribersPage));
const SubscriberPage = lazyPage(() => import('./billing/SubscriberPage').then((m) => m.SubscriberPage));
const PremiumAccessPage = lazyPage(() => import('./billing/PremiumAccessPage').then((m) => m.PremiumAccessPage));
const BillingHistoryPage = lazyPage(() => import('./billing/HistoryPage').then((m) => m.HistoryPage));
const PreviousAppPage = lazyPage(() => import('./billing/PreviousAppPage').then((m) => m.PreviousAppPage));
const PriceChangesPage = lazyPage(() => import('./billing/PriceChangesPage').then((m) => m.PriceChangesPage));
const BillingSettingsPage = lazyPage(() => import('./billing/BillingSettingsPage').then((m) => m.BillingSettingsPage));
const AlertsPage = lazyPage(() => import('./notifications/AlertsPage').then((m) => m.AlertsPage));
const AnnouncementList = lazyPage(() => import('./resources/notifications').then((m) => m.AnnouncementList));
const AnnouncementShow = lazyPage(() => import('./resources/notifications').then((m) => m.AnnouncementShow));
const AnnouncementCreate = lazyPage(() => import('./notifications/AnnouncementForm').then((m) => m.AnnouncementCreate));
const AnnouncementEdit = lazyPage(() => import('./notifications/AnnouncementForm').then((m) => m.AnnouncementEdit));
const AccountPage = lazyPage(() => import('./resources/account').then((m) => m.AccountPage));
const CampaignCreate = lazyPage(() => import('./resources/leadership/campaigns').then((m) => m.CampaignCreate));
const CampaignEdit = lazyPage(() => import('./resources/leadership/campaigns').then((m) => m.CampaignEdit));
const CampaignList = lazyPage(() => import('./resources/leadership/campaigns').then((m) => m.CampaignList));
const CampaignShow = lazyPage(() => import('./resources/leadership/campaigns').then((m) => m.CampaignShow));
const WeeklyChallengeCreate = lazyPage(() => import('./resources/leadership/weeklyChallenges').then((m) => m.WeeklyChallengeCreate));
const WeeklyChallengeEdit = lazyPage(() => import('./resources/leadership/weeklyChallenges').then((m) => m.WeeklyChallengeEdit));
const WeeklyChallengeList = lazyPage(() => import('./resources/leadership/weeklyChallenges').then((m) => m.WeeklyChallengeList));
const WeeklyChallengeShow = lazyPage(() => import('./resources/leadership/weeklyChallenges').then((m) => m.WeeklyChallengeShow));
const SponsorCreate = lazyPage(() => import('./resources/leadership/sponsors').then((m) => m.SponsorCreate));
const SponsorEdit = lazyPage(() => import('./resources/leadership/sponsors').then((m) => m.SponsorEdit));
const SponsorList = lazyPage(() => import('./resources/leadership/sponsors').then((m) => m.SponsorList));
const SponsorShow = lazyPage(() => import('./resources/leadership/sponsors').then((m) => m.SponsorShow));
const TipCompetitionCreate = lazyPage(() => import('./resources/leadership/tipCompetitions').then((m) => m.TipCompetitionCreate));
const TipCompetitionEdit = lazyPage(() => import('./resources/leadership/tipCompetitions').then((m) => m.TipCompetitionEdit));
const TipCompetitionList = lazyPage(() => import('./resources/leadership/tipCompetitions').then((m) => m.TipCompetitionList));
const TipCompetitionShow = lazyPage(() => import('./resources/leadership/tipCompetitions').then((m) => m.TipCompetitionShow));
const MonthlyRewardCreate = lazyPage(() => import('./resources/leadership/monthlyRewards').then((m) => m.MonthlyRewardCreate));
const MonthlyRewardEdit = lazyPage(() => import('./resources/leadership/monthlyRewards').then((m) => m.MonthlyRewardEdit));
const MonthlyRewardList = lazyPage(() => import('./resources/leadership/monthlyRewards').then((m) => m.MonthlyRewardList));
const MonthlyRewardShow = lazyPage(() => import('./resources/leadership/monthlyRewards').then((m) => m.MonthlyRewardShow));

const AppUserEdit = lazyPage(() => import('./resources/appUsers').then((m) => m.AppUserEdit));
const AppUserList = lazyPage(() => import('./resources/appUsers').then((m) => m.AppUserList));
const AppUserShow = lazyPage(() => import('./resources/appUsers').then((m) => m.AppUserShow));

const CUSTOM_PAGES: Record<string, object> = {
  // App Users: list, page and edit (no create: students and teachers sign up in the app).
  app_users: { list: AppUserList, show: AppUserShow, edit: AppUserEdit, create: undefined },
  // Cities & Schools, Languages, Student Feedback, Legal & About. Student
  // Feedback has no forms: only the status of a report changes, on its page.
  cities: { list: CityList, show: CityShow, create: CityCreate, edit: CityEdit },
  schools: { list: SchoolList, show: SchoolShow, create: SchoolCreate, edit: SchoolEdit },
  languages: { list: LanguageList, show: LanguageShow, create: LanguageCreate, edit: LanguageEdit },
  report_problems: { list: ProblemReportList, show: InboxShow, edit: undefined },
  feedback: { list: FeedbackList, show: InboxShow },
  ratings: { list: RatingList, show: InboxShow },
  share_records: { list: ShareList, show: InboxShow },
  terms_and_conditions: { list: TermsList, show: TermsShow, create: TermsCreate, edit: TermsEdit },
  authors_and_contributors: { list: AuthorsList, show: AuthorsShow, create: AuthorsCreate, edit: AuthorsEdit },
  about_us: { list: AboutUsList, show: AboutUsShow, create: AboutUsCreate, edit: AboutUsEdit },
  campaigns: { list: CampaignList, show: CampaignShow, create: CampaignCreate, edit: CampaignEdit },
  sponsors: { list: SponsorList, show: SponsorShow, create: SponsorCreate, edit: SponsorEdit },
  weekly_challenges: { list: WeeklyChallengeList, show: WeeklyChallengeShow, create: WeeklyChallengeCreate, edit: WeeklyChallengeEdit },
  tip_competitions: { list: TipCompetitionList, show: TipCompetitionShow, create: TipCompetitionCreate, edit: TipCompetitionEdit },
  monthly_reward_configs: { list: MonthlyRewardList, show: MonthlyRewardShow, create: MonthlyRewardCreate, edit: MonthlyRewardEdit },
  // Shields, Shadow Categories, Shadows: a final catalogue, only texts and images are edited (no create).
  shields: { list: ShieldList, show: ShieldShow, edit: ShieldEdit },
  shadow_categories: { list: ShadowCategoryList, show: ShadowCategoryShow, edit: ShadowCategoryEdit },
  shadows: { list: ShadowList, show: ShadowShow, edit: ShadowEdit },
  avatar_accessories: { list: AccessoryList, show: AccessoryShow, create: AccessoryCreate, edit: AccessoryEdit },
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
        <Route path="/billing/catalogue" element={<CataloguePage />} />
        <Route path="/billing/subscribers" element={<SubscribersPage />} />
        <Route path="/billing/subscribers/:id" element={<SubscriberPage />} />
        <Route path="/billing/premium" element={<PremiumAccessPage />} />
        <Route path="/billing/history" element={<BillingHistoryPage />} />
        <Route path="/billing/previous-app" element={<PreviousAppPage />} />
        <Route path="/billing/price-changes" element={<PriceChangesPage />} />
        <Route path="/billing/settings" element={<BillingSettingsPage />} />
        <Route path="/alerts" element={<AlertsPage />} />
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
        options={{ label: 'Announcements' }}
        icon={CampaignIcon}
        list={AnnouncementList}
        show={AnnouncementShow}
        create={AnnouncementCreate}
        edit={AnnouncementEdit}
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
