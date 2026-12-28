# XP and Monthly Rewards: rules, gaps, and the designs of changes 023 (XP history events), 024 (monthly XP collection) and 025 (monthly job)

Status: **review draft, revision 11** (Competition Prizes and Monthly Prizes: one claim standard, competition XP claimed once db change 026 is applied; no feature switches: §10). Revision 10: the nine titles redesigned and agreed, a student can win several titles (§9). Revision 9: step 2b, the monthly job and Admin thresholds (§8). Revision 8: step 2, the monthly titles API (§7), the job's db change renumbered 025. Revision 7 (reward event XP locked in Admin, the 50 XP fixed in code, §5.3 / §6.5; revision 6: Booster removed, §1.2; final audit §6). Revision 5: (XP rules at a glance §0 and the XP tracking implementation plan §5 added; monthly
rewards db change renumbered 024; revision 4: data review §2c, Booster kept §1.2)

**Decision (22 Dec): old XP data is preserved as it is, never corrected or back-filled. From now on every XP change
is tracked with a complete history (§5).** (branch `feature/student-of-the-month-achievements`). Nothing here is implemented
or applied yet. Every statement was checked in the Node 2.0 code (`apps/api`), the Rails repository (`Tedix_Backend`),
the 2.0 prototype (`tedix2.0_frontend`) and the old app (`Tedix_Frontend`).

Decisions already taken (21 Dec; **22 Dec: a student can win several titles in a month, each title once, §9**): one reward per student per month (superseded), strict cap, deterministic ties; eligible = registered,
verified, active students; 9 metrics with *Challenger of the Month* shown as **Most Consistent**; thresholds in Admin,
defaults after the data review; labels and images on the FE by metric key; own rewards only (no public list); gift claim
with the existing parent consent; **monthly XP prizes are collected by a tap**; historical Rails XP prizes are not
credited; Shadow fallback, Campaign and TIP XP move to the common XP function in a **separate step after monthly rewards**.

---

## 0. XP rules at a glance (target, after §5)

| Flow | XP | When | Shield | Credited | Once by |
|---|---|---|---|---|---|
| Lesson answer | 10 first try (also after a hint), 5 after a retry | the exercise is answered right | **yes** | at once | item state + `requestId` |
| Micro-lesson summary | 50 | summary opened | **yes** | at once | once per micro-lesson |
| Puzzle Mix / Training / Weekly / Periodic / Special answer | 10 / 5 | answered right | **yes** | at once | item state + `requestId`; Periodic/Special: only what beats the earlier best attempt |
| Training Arena entry | 20 | a run starts | **yes** | at once | max 2 a day (India) |
| Periodic / Special entry | 50 | first entry of a campaign | **yes** | at once | once per campaign |
| Daily goal | 10 / 20 / 30 / 40 | goal of 1–4 distinct lessons reached | no | at once | once a day |
| Streak goal | 20 / 50 / 100 / 150 | 2 / 4 / 7 / 10 days in a row | no | at once | once per streak |
| Share | 10 | first share of an item | no | at once | once per exercise of a flow, once per activity for a result |
| Report | 10 | first report of an exercise or summary | no | at once | once per item, 5 different items a day (India) |
| Rating, feedback | 10 each | first one of an activity | no | at once | once per activity |
| Guest AHA | 50 | guest solves the AHA exercise | no | at once | once per account |
| Shadow fallback | 50 | Shadow claim when no Shadow is left | no | at the claim (tap) | session `shadow_unlocked` |
| Campaign XP prize | set by Admin | campaign results | no | **claim** once 026 is applied; else at results | allocation `credited_at` + one history row (§10) |
| TIP XP prize | set by Admin | Admin finalizes the TIP | no | **claim** once 026 is applied; else at finalize | allocation `credited_at` + one history row (§10) |
| Monthly XP prize | set by Admin | monthly job | no | **claim** (Monthly Prizes, or the older collect) | allocation `collected_at` + one history row |
| Inactivity | −100 (never below 0) | sign-in after 7+ days away | no | at sign-in | once per absence |

**Everywhere:** one function (`XpService`) changes XP; it locks the account row, writes one history row and updates
`total_xp` and `learning_premium` in the same transaction as the action that earned the XP. The active Shield (the only multiplier)
multiplies only the rows marked **yes** (learning and competing), never rewards, goals, shares or penalties.
Repeating a lesson earns its answer XP again; goals count distinct lessons.

## 1. The XP system today

### 1.1 Ledger and balance

- `accounts.total_xp` is the balance; `accounts.learning_premium` follows it (1000 XP or more).
- `bx_block_educational_gamification_accounts_event_points` is the history: one row per credit or debit, pointing at an
  event (`bx_block_educational_gamification_event_points`: `key`, `xp`, `description`, `category_type`).
- Event XP values live in the database (Admin › Event Points), not in code. The values below are the Rails seeds and
  migrations (`import_event_point.rb`, `20261112060155_realign_event_points.rb`) and the Node db changes; query 6 of the
  data review lists the live values.
- In Node, `XpService.award(key)` writes the history row and the balance in one transaction (the account row locked).

### 1.2 Multiplier: the Shield (Booster removed from Node 2.0)

`XpService.award` multiplies only keys in `BOOSTED_XP_KEYS` (learning and competing), and only by the **active Shield**
(x2 or x3, the multiplier saved at activation). It is the only XP multiplier of the 2.0 app. Goals, shares, guest AHA,
penalties and rewards are never multiplied. The history row keeps the **original XP** (`metadata.base_xp`), the
**multiplier** (`metadata.xp_multiplier`, `boost = 'shield'`, `shield_id`, `account_shield_id`) and the **credited XP**
(`xp`); bonus = `xp − base_xp`.

**Shield lifecycle** (`CollectionService`, data in `account_shields`):

1. **Claim** — when every Shadow of a Shield is unlocked, the student claims it: one `account_shields` row
   (`unlocked_at`, `active = false`). No XP.
2. **Activate** — once per Shield, and only while no other Shield is running: `active = true`, `activated_at = now`,
   `active_until = now + duration` (calendar days/weeks/months, India time), `xp_multiplier` = the Shield's multiplier
   saved at that moment (change 016), so editing the Shield later never changes a running boost. No XP.
3. **Running** — every award of a learning/competing key is multiplied; the history row records `base_xp`,
   `xp_multiplier`, `boost = 'shield'`, `shield_id`, `account_shield_id`.
4. **End** — the clock decides (`active_until`); a sweeper sets `active = false` afterwards. The row stays as the
   record of the activation; a Shield is never activated twice.

**Booster: removed from Node 2.0 (decision of 22 Dec).** The app does not use Boosters; the Shield is enough.

| Evidence | Finding |
|---|---|
| Data review (local baseline, query 5) | 32 old XP history rows were boosted by a Booster; 22 Booster rows are stored; 3 definitions; **0 running now**. |
| Rails code today | `AccountsBooster` rows are created only by `TreasureChestRewardService#grant_booster`, which nothing calls. |
| Old app / 2.0 prototype | The old app reads `current_booster_id`; the 2.0 prototype has Shields only. |

What was removed (22 Dec): the Booster lookup and "higher of Booster and Shield" rule in `XpService.award` (history rows no
longer name a booster: `accounts_booster_id` stays empty), Admin › Boosters (the page and its API `GET/PUT /admin/api/boosters`),
and the *Booster* choice of Treasure Chest rewards. **Kept as they are:** the Rails tables (`*_boosters`,
`*_accounts_boosters`), their rows and the 32 old history rows (data is never changed); a Booster row left in the database
has no effect on 2.0 XP (tested). A Booster feature can be added again later on the same `XpService` (one multiplier rule).

**Treasure chests:** 0 chest definitions on the local baseline, and no table records a chest given to a student (usage
can only be read from the code: the service that gives chests is never called). Unchanged; any decision is separate.

### 1.3 Every XP event in the app (Node 2.0)

Legend — *Auto*: credited during the call that earns it. *Tap*: the student collects it. *Shield*: Shield multiplier
applies. *History*: a row in the XP history. *Once*: how a second credit is prevented.

| # | Event key (XP) | When | Called from | Auto/Tap | Shield | History | Duplicate credit prevented by |
|---|---|---|---|---|---|---|---|
| 1 | `lesson_question_correct_first_attempt` (10) | A lesson exercise answered right the first time | `LessonService.act` → `XpService.award` (POST `lesson-sessions/{id}/exercises/{id}/answer`) | Auto | yes | yes | item state (pending → correct) + `requestId` replay |
| 2 | `lesson_question_correct_after_retry` (5) | Right after a retry | same | Auto | yes | yes | same |
| 3 | `lesson_ml_summary_viewed` (50) | Micro-lesson summary opened | `LessonService.summaryViewed` (POST `…/micro-lessons/{id}/summary-viewed`) | Auto | yes | yes | `hasAward` per micro-lesson |
| 4 | `competition_question_correct_first_attempt` (10) | Right first time in Puzzle Mix, Training Arena, Weekly Challenge, Periodic/Special Arena | `competition-run.awardCorrect` from each service's `act` (exercise answer) | Auto | yes | yes | item state + `requestId`; Periodic/Special credit only what beats the earlier best attempt (`creditOf`) |
| 5 | `competition_question_correct_after_retry` (5) | Right after a retry, same flows | same | Auto | yes | yes | same |
| 6 | `training_competition_joined` (20) | A Training Arena run starts | `TrainingArenaService.awardEntryXp` | Auto | yes | yes | at most 2 a day (India day) |
| 7 | `main_stage_competition_joined` (50) | First entry of a Periodic Arena | `CampaignArenaService.start` | Auto | yes | yes | once per campaign (first attempt only) |
| 8 | `special_arena_competition_joined` (50) | First entry of a Special Arena | same | Auto | yes | yes | same |
| 9 | `daily_goal_1_lesson` … `_4_lessons` (10/20/30/40) | Daily goal reached (distinct lessons completed) | `streak.afterLearningCompleted` from the 5 completion hooks | Auto | no | yes | once per India day, advisory lock `streak:<id>` |
| 10 | `streak_goal_2_days` … `_10_days` (20/50/100/150) | Streak goal reached | same | Auto | no | yes | once per streak, same lock |
| 11 | `lesson_question_shared`, `lesson_scorecard_shared`, `competition_question_shared`, `competition_scorecard_shared` (10 each) | A share | `SharingService.share` (POST `/shares`) | Auto | no | yes | rewarded `share_records` of the same exercise (per flow) or activity, `reward_key`, `requestId` |
| 12 | `guest_aha_completed` (50) | Guest solves the AHA exercise | `GuestService.ahaCompleted` (POST `/guest/aha/answer`, or `/guest/aha-completed` for the app's own exercise) | Auto | no | yes | `hasAward` (once per account) |
| 13 | `week_of_inactivity` (−100, capped at the balance) | Sign-in after 7+ days away (balance above 0; with 0, a log line only) | `LoginEffectsService.inactivityPenalty` → `XpService.award` *(step 1)* | Auto | n/a | yes | once per absence |
| 14 | `shadow_fallback_xp` (50) *(step 1)* | Shadow claim when every Shadow is already unlocked | `ShadowRewardService.unlockNext` → `XpService.awardReward` (Puzzle Mix, Training, Weekly claim) | **Tap** (the Shadow claim) | no | **yes** | session `shadow_unlocked` (Puzzle Mix: also once a day) |
| 15 | `campaign_reward_xp` (prize amount) *(step 1)* | Periodic/Special results | `CampaignResultsService.givePrize` → `XpService.awardReward` (background) | Auto | no | **yes** | results built once per campaign (campaign row locked), allocation row |
| 16 | `tip_reward_xp` (prize amount) *(step 1)* | Admin › TIP › Finalize | `TipRewardsService.finalize` → `XpService.awardReward` (Admin API) | Auto | no | **yes** | allocation status pending → credited, under the competition lock |
| 17 | *(none)* Monthly XP prize | – | not built in Node; Rails marks it credited **without adding XP** | – | – | – | – |
| 18 | `report_a_problem` (10) | First report of an exercise or a summary | `StudentFeedbackService.report` (POST `/reports`) | Auto | no | yes | XP history `metadata.item`; at most 5 a day (India day) |
| 19 | `rate`, `feedback` (10 each) | First rating / feedback of an activity | `StudentFeedbackService` (POST `/ratings`, `/feedback`) | Auto | no | yes | XP history `metadata.activity`; the previous app's rewarded lesson rows |
| – | `onboarding_challenge_completed` (20) | Rails only: the old app's onboarding challenge (`AccountsController`, once per account) | not migrated (the 2.0 equivalent is the guest AHA, #12) | – | – | – | – |
| – | `lesson_summary_video_viewed` (20) | Defined, **credited by no code** (Rails only reads it in a report) | – | – | – | – | – |

The data review found these two in the live event list (query 6); `onboarding_challenge_completed` was credited 22
times in the last 90 days on the local baseline (by Rails).

Old event keys that Rails realigned (`good_answer_on_lesson_quiz`, `finish_lesson`, `challenge_*`, `share_exersice`,
`lesson_daily_limit`, `streak_goal_achieved`) are no longer credited by any code.

### 1.4 Gaps

*Status after step 1 (§5): gaps 1, 4 and 5 are fixed in the code (pending DB change 023); 2, 3, 6, 7 and 8 remain as described.*

1. **Untracked XP**: #14 Shadow fallback, #15 Campaign prize, #16 TIP prize change `total_xp` with no history row.
2. **Monthly XP prizes were never credited** by Rails (decision: historical ones stay as they are).
3. **Prize XP is automatic in the API but a tap in the prototype** (competition prizes: "+N XP" button).
4. **No way to credit a variable amount with a key** (`event_points.xp` is fixed); prizes need it.
5. **The inactivity penalty bypasses `XpService`** and stamps `created_at = now()` (database time) where every other row
   uses UTC wall-clock time as Rails does.
6. **Booster**: no app use; removed from Node 2.0 on 22 Dec (§1.2). Old rows and history are kept.
7. **Rails monthly metric bugs** (reference for the new code): `best_focused_student` reads `arena_attempts.is_correct`,
   a column that does not exist (the metric always fails and is skipped); gift claims set a status `approved` the
   allocation enum does not have (claiming fails); no thresholds, arbitrary ties, no backfill after skipping a winner.
8. Rating / problem report / feedback XP: in Node since DB change 037 (#18, #19).

No duplicate-credit path was found in the session flows (#1–#13): each credit is tied to an item state, a request id,
an advisory lock or a "has award" check.

---

## 2. Proposed XP standard

### 2.1 Rules

1. **Every XP change goes through `XpService`** and writes one history row in the same transaction as the balance.
   No other code updates `total_xp`.
2. **Fixed-amount events** use `award(key)` as today.
3. **Variable-amount prizes** use a new `awardReward(key, amount, source)`: the event row exists with `xp = 0`
   (definition only); the history row holds the amount, `metadata = { source_type, source_id, base_xp }`.
4. **The active Shield multiplies learning and competing XP only** (`BOOSTED_XP_KEYS`: events #1–#8); it is the only
   multiplier. Never goals, shares, AHA, penalties or prizes: a prize decided by an admin must be worth the same to
   everyone.
5. **Idempotent through the source row**: lock the source (allocation, item, share…), check its state, save the history
   row id on it (`accounts_event_point_id`).
6. **Prize XP is collected by a tap**; gifts follow the claim + parent-consent flow. No expiry exists today for either
   (the 14 days in parent consent are the parent's link) and none is added.
7. **Monthly metrics use the base XP of completed sessions** (attempts' `xp_earned`), never multiplied.

### 2.2 Planned changes, in order (each a separate reviewed step)

| Step | Change | Touches live flows |
|---|---|---|
| 1 | **XP tracking (§5)**: `XpService.awardReward`; Shadow fallback, Campaign prize, TIP prize and the inactivity penalty through `XpService`; db change **023** (the event rows) | history added; amounts and timing unchanged |
| 2 | **Monthly titles app API** (all titles, filters, details, tap to collect, gift claim, popup), §7, db change **024** (collection columns) | no (new) |
| 2b | **Monthly job and Admin thresholds**, §3–4 and §8, db change **025** | no (new; waits until every active title has thresholds) |
| 3 | Campaign and TIP XP prizes become **tap to collect**, together with the FE | yes: coordinate with FE |
| 1b | **Booster removed** from Node 2.0 (§1.2, decision of 22 Dec): Shield is the only multiplier | no visible change (no Booster runs) |

### 2.3 Booster (removed)

See §1.2. Monthly metrics are not affected: they use the base XP of answers, before any multiplier (rule 7).

---

## 2b. Data review queries

`monthly-rewards-data-review.sql` (shared with this document): read-only aggregates, no personal data, for 2–3 recent
months. It returns: the month overview; the distribution (p50–p99, max) of every metric; ties at the top; existing
monthly configs and allocations, and the duplicate checks of 024; booster evidence and treasure-chest definitions (§1.2, informational);
and every XP event with its live value and use in the last 90 days. Thresholds are chosen from it.

How it counts (the same rules the monthly job will use):

- Completed sessions only (`status = 1`), placed in a month by `completed_at` in India time; only the two months it
  needs are read (the reviewed month and the one before, for Improver).
- Sessions of Lessons, Puzzle Mix, Training Arena (`arena_type = 0 AND campaign_id IS NULL`, as Node) and Weekly
  Challenge. **Periodic and Special Arena sessions are not counted in any metric**: a student has up to 3 attempts per
  campaign (summing them would inflate scores) and campaigns have their own leaderboards and prizes. They appear only
  in the month overview.
- XP = the answers' `xp_earned` (before any Shield), from the answer tables Rails and Node both write.

**Best Focused Student: provisional calculation.** The review approximates "correct at the first try" as an answer that
earned XP and is not a retry (`xp_earned > 0 AND is_retry IS NOT TRUE`). This also counts a first answer given after
opening a hint, and relies on XP being awarded for every correct answer (a repeated lesson may award none). It is
**not the approved formula**: the final definition (for example from the 2.0 session items: `state = 'correct'`,
`retry_count = 0`, `hint_used = false`, with a rule for sessions of the old app) is decided when the metric is
implemented, and reviewed separately.

## 2c. Data review results (October and November 2026) and the threshold proposal

Source: `Claude outputs/data-review-2026-10.txt` and `data-review-2026-11.txt`, run on the **local baseline database**
(`tedix_dev_baseline_20261210`). Both runs completed without errors and ended with `ROLLBACK`.

### What the data shows

| | October | November |
|---|---|---|
| Eligible students | 140 | 140 |
| Students with counted sessions | 12 | 13 |
| Completed sessions (Lessons / Puzzle Mix / Training / Weekly) | 92 (21 / 15 / 50 / 6) | 57 (7 / 27 / 16 / 7) |
| Periodic/Special sessions (not counted) | 16 | 4 |
| Students active in both months with 100+ XP the month before | – | 1 |

| Metric value | October: students · p50 · p75 · max | November: students · p50 · p75 · max |
|---|---|---|
| Best Achiever (XP) | 12 · 225 · 395 · 845 | 13 · 40 · 105 · 850 |
| Training Champion (XP) / runs | 9 · 40 · 45 · 85 / runs p50 4, max 12 | 6 · 5 · 10 · 55 / runs p50 1, max 6 |
| Finest Weekly Challenger (XP) / done | 6 · 10 · 10 · 10 / max 1 | 7 · 10 · 10 · 10 / max 1 |
| Best Puzzle Mixer (XP) / runs | 7 · 40 · 105 · 265 / max 6 | 7 · 40 · 250 · 765 / max 16 |
| Performer of the Month (lesson XP) / lesson sessions | 7 · 290 · 445 · 485 / max 5 | 4 · 90 · 100 · 150 / max 2 |
| Most Consistent (active days) | 12 · 1 · 2 · 11 | 13 · 1 · 2 · 8 |
| Best Shadow Finder (Shadows) | 7 · 2 · 3 · 5 | 7 · 1 · 5 · 14 |
| Best Focused Student (provisional, 20+ answers) | 7 · 51.6% · 62.7% · 63.2% | 4 · 58.0% · 73.1% · 76.4% |
| Improver (prev ≥ 100 XP) | – | 1 student, −57.4% |

Existing data that change 024 must keep: configs for Best Focused Student (gift, 5 winners), Best Puzzle Mixer (112 XP,
5 winners, processed by Rails for October) and Training Champion (100 XP, 3 winners, never processed); 5 October
allocations, all Best Puzzle Mixer, status `credited` (XP never added, Rails bug, decision: not credited); no student
with two rewards in a month; no config sharing a metric; none stuck in processing.

### Data limitations

1. **Not representative.** A development snapshot with 12–13 active students a month, most likely test and QA
   accounts. Percentiles from 7 students are anecdotes, so the thresholds below come from **what a deserving month
   looks like in the product** (sessions, days, correct answers), checked against these numbers, and not from the
   percentiles alone.
2. **Large swings between months** (Best Achiever p50 225 → 40; Performer max 485 → 150; Puzzle Mix max 265 → 765):
   at this size one student changes everything. Thresholds are kept in natural units, which do not drift with
   participation, and stay editable in Admin.
3. **Re-run the same review on production-like data** (2–3 months, read-only, run by you) before
   the job's thresholds are set (it gives nothing until then), and adjust the defaults in Admin if needed.

### Calculation concerns found

1. **Training Arena XP per completed run is very low** (October: 9 students, up to 12 runs, best 85 XP; a full run has
   15 questions, 10 XP each). Completed runs here seem to have very few correct answers, or answer rows without XP.
   **To verify before Training Champion goes live** (compare a few runs' `arena_attempts` with their
   `arena_session_items`).
2. **Weekly Challenge XP never exceeds 10** and each student did at most 1 challenge a month; 6 of 7 students tie at
   10 XP in November. Either the challenges here have very few exercises or the XP is not discriminating. **To verify**
   (number of exercises per challenge and `xp_earned` of 2.0 weekly attempts). Until then, time decides most places.
3. **The XP history can't be used for metrics**: in the last 90 days it holds only 7 + 7 competition answer credits,
   while the answer tables show far more competition XP. Older Rails flows added XP to the balance directly (gap 7 of
   §1.4), so the answer tables (`xp_earned`) remain the right source, as the review does.
4. **Performer counts lesson sessions, not distinct lessons**: a repeated lesson counts again. The job will count
   **distinct lessons**.
5. **Best Shadow Finder depends on the Shadows left**: a student who has unlocked every Shadow gets 50 XP instead and
   can't score. Accepted; worth knowing when reading results.
6. **Best Focused Student** uses the provisional "first try" approximation (§2b); **Improver** had a single candidate in
   November. Neither can be validated on this data.

### Proposed defaults (editable in Admin; `winner_count` is a strict maximum)

A student must meet **every** threshold of a metric to be eligible; eligible students are ranked, and at most
`winner_count` win. No winner is valid. Suggested `winner_count`: **1** for the narrow metrics, **3** for the broad ones;
the existing Rails values (5, 5, 3) are high for current participation and could be lowered in Admin.

| Priority | Metric | Ranked by (tie-breakers after) | Proposed minimum to be eligible | Suggested max winners | Oct / Nov eligible with these |
|---|---|---|---|---|---|
| 1 | Best Achiever | XP of counted sessions | **300 XP** and **4 active days** | 3 | ≤2 / ≤1 |
| 2 | Training Champion | Training XP (less time) | **4 completed runs** and **150 XP** | 3 | 0 / 0 (see concern 1) |
| 3 | Finest Weekly Challenger | Weekly XP (less time) | **2 completed challenges** and **20 XP** | 1 | 0 / 0 (see concern 2) |
| 4 | Best Puzzle Mixer | Puzzle Mix XP (less time) | **3 completed runs** and **150 XP** | 3 | ≤1 / ≤2 |
| 5 | Performer of the Month | Lesson XP, then accuracy | **3 distinct lessons** and **200 lesson XP** | 3 | ≤4 / 0 |
| 6 | Best Focused Student *(provisional)* | first-try rate | candidate: **60 answers** and **70%** | 1 | not validated |
| 7 | Improver of the Month *(provisional)* | XP growth % | candidate: prev **200 XP**, now **300 XP**, growth **+25%** | 1 | not validated |
| 8 | Most Consistent | active days (then XP) | **8 active days** | 1 | 1 / 1 |
| 9 | Best Shadow Finder | Shadows unlocked | **3 Shadows** | 1 | 2 / 2 |

"Eligible with these" is read from the two months' distributions. The review gives each metric's distribution
separately, so for thresholds on two values it is an upper bound (≤): it can't tell whether the same student meets both.
Priority = the Rails order (starting value of the new
`priority` column; Admin can reorder). Because a student receives one reward a month, the broad metric first (Best
Achiever) takes the most active student, and the next places go to others.

**Reasoning per metric**

- **Best Achiever (300 XP, 4 days):** 300 XP is about 30 correct first tries: a real month of work, not one session.
  The 4 active days (about one a week) keep a single burst from winning the top title; 8 days was considered but only
  one student a month reached it here, which would make the top title depend on Most Consistent's criterion. October:
  4 students had 300+ XP and 2 had 4+ days; November: 2 had 300+ XP and 1 had 4+ days.
- **Training Champion (4 runs, 150 XP):** at least one run a week, and the equal of one full run's worth of correct
  answers. Nobody qualifies on this data, because of concern 1: **confirm concern 1 before activating**; if the low XP is
  a data artefact, keep these values; if training XP is lower by design, lower the XP minimum, not the runs.
- **Finest Weekly Challenger (2 challenges, 20 XP):** a monthly title for the Weekly Challenge should need more than one
  week. Nobody qualifies here (max 1 challenge a month in this data); revisit with concern 2.
- **Best Puzzle Mixer (3 runs, 150 XP):** clearly above the casual run (p50 40 XP, 1 run) while within reach of the
  regular players (top XP: Oct 265; Nov 765 and 250; up to 6 and 16 runs). In October Rails gave this prize to 5
  students; with this data the 5th place had about 35–40 XP, the forced allocation this design removes.
- **Performer of the Month (3 distinct lessons, 200 XP):** a student who finished several lessons well. October: at most 4
  students (4 of 7 had 290+ lesson XP, and 4 had 3+ lesson sessions; distinct lessons are not in the review); November none
  (max 150 XP, 2 lessons), the intended outcome for a quiet month.
- **Most Consistent (8 days):** two learning days a week. One student each month (11 and 8 days); most students had 1–2.
- **Best Shadow Finder (3 Shadows):** more than the 1–2 a casual player unlocks; two students each month.
- **Best Focused Student (provisional):** the candidate needs enough answers for a rate to mean something (60) and a
  rate clearly above this data's median (52–58%). **Not final** until the "first try" calculation (§2b) is approved and
  validated on real data. Its config should stay **inactive** until then: the existing Best Focused Student config is
  **active** (gift, 5 winners), so it must be deactivated in Admin before the thresholds are set (the job runs once every active title has them).
- **Improver of the Month (provisional):** needs a real base the month before (200 XP), a real month now (300 XP) and
  a clear growth (+25%), so that 10 → 100 XP never wins. Only one candidate in this data, with negative growth:
  **not final**; keep the config **inactive** until validated on production-like data.

Next: if you approve these defaults, they become the starting `criteria` of each config (written by Admin, not by the
db change), with Best Focused Student and Improver left inactive.

## 3. Monthly rewards flow (approved decisions applied)

- **Job:** Node, no switch (22 Dec: Rails is no longer running). It gives nothing while an active title has no thresholds,
  so a month is never given half set up. The Rails Sidekiq job `processing_monthly_rewards` stays off. A check every 10 minutes; a run takes a Postgres advisory lock, so
  one instance works at a time.
- **Which month:** only the previous India-time month, once it has ended. Months already handled (a run row exists,
  including the backfilled Rails months) are never processed again. A failed run is retried by the job; an admin can also
  retry it. Older months are never processed automatically.
- **Sessions:** `status = completed` only, month by `completed_at` in India time. Lessons, Puzzle Mix, Training Arena
  and Weekly Challenge; Periodic and Special Arena sessions do not count in monthly metrics (§2b).
- **Eligible:** student role, verified (`activated`), `status = regular`, not blacklisted, not suspended on the day of the
  run, not an unregistered guest.
- **Winners:** active configs by `priority`; for each, eligible students that meet its thresholds, ranked by the metric
  and fixed tie-breakers (metric tie-breaker → less time → earlier last session → account id); skip anyone already
  rewarded that month; stop at `winner_count` (strict cap). Zero winners is valid.
- **Saving:** the whole month in one transaction (allocations with a copy of the prize and score, run row, popup flag).
  XP is **not** credited here: it is collected later (rule 6).
- **App API (step 2, implemented: §7):** `GET /me/achievements/monthly` (all titles; `?year=` / `?year=&month=` filters),
  `GET /me/achievements/monthly/{year}/{month}/{metricKey}`, `POST /me/achievements/monthly/{id}/collect` (XP), `POST
  /me/achievements/monthly/{id}/claim` (gift, campaign claim body and parent consent), `POST /me/achievements/monthly/popup/seen`.
  Own rewards only.
- **Other winners:** the prototype and the old app show **only the student's own titles** (the old app used
  `monthly_rewards/history`; the Rails list of all winners was never used by the app). No public list is added.
- **Names, descriptions, images:** FE, by metric key. The API returns the key.

### Metric keys (Rails enum values kept)

| id | key | Label (FE) |
|---|---|---|
| 0 | `best_focused_student` | Best Focused Student (formula still to be approved, §2b) |
| 1 | `improver_of_month` | Improver of the Month (thresholds provisional, §2c) |
| 2 | `finest_weekly_challenger` | Finest Weekly Challenger |
| 3 | `best_puzzle_mixer` | Best Puzzle Mixer |
| 4 | `training_champion` | Training Champion |
| 5 | `challenger_of_month` | **Most Consistent** (label only; the key and id stay) |
| 6 | `performer_of_month` | Performer of the Month |
| 7 | `best_achiever` | Best Achiever |
| 8 | `best_shadow_finder` | Best Shadow Finder |

Thresholds are stored per config (`criteria`, below) and edited in Admin. Proposed defaults: §2c (Best Focused Student and Improver provisional).

---

## 4. Database change 025: monthly job (design, step 2b; was numbered 024)

> **As implemented (§8):** the XP collection columns moved to 024; `priority` is an integer with a sequence default (a config
> created later goes to the end); runs have the statuses `completed` / `failed` only (a month is written in one transaction,
> so a running state is never saved). The final scripts are in `db/changes/025-monthly-reward-job/` and docs/DB_CHANGES.md.

Folder `db/changes/025-monthly-rewards/` (requires 023 and 024) with `check-before.sql`, `up.sql`, `verify.sql`, `down.sql`, and a section in
`docs/DB_CHANGES.md`, like 019–022. `@kind additive`: Rails keeps working (it ignores new columns and the new table).

### 4.1 `check-before.sql` (read-only; must return no problem rows)

1. Two allocations of one student in one month: `SELECT account_id, year, month, count(*) FROM monthly_reward_allocations
   GROUP BY 1,2,3 HAVING count(*) > 1` → if any, **stop**: the unique index can't be created. They are listed with ids,
   prize and status for your decision (nothing is deleted by the change).
2. Two configs with the same `metric_type` (Rails validates it in Ruby only) → stop, listed.
3. Configs stuck with `processing = true` → listed (up.sql clears them; Node no longer uses the flag).
4. Allocations whose `month`/`year` are invalid or in the future → listed.
5. Change 023 applied (the event `monthly_reward_xp` exists) → otherwise stop.
6. Owner of the tables (ALTER needs the owner), as in earlier changes.
7. Information: months that already have Rails allocations or a `last_processed_*` on a config (they become `rails` runs).

### 4.2 `up.sql` (one transaction, `lock_timeout = 10s`, re-run refused)

```sql
-- configs: order and thresholds
ALTER TABLE monthly_reward_configs
  ADD COLUMN priority smallint,
  ADD COLUMN criteria jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Rails' fixed order (MonthlyRewardDistributionService::METRIC_TYPE_PRIORITY) becomes the starting priority.
UPDATE monthly_reward_configs SET priority = CASE metric_type
  WHEN 7 THEN 1 WHEN 4 THEN 2 WHEN 2 THEN 3 WHEN 3 THEN 4 WHEN 6 THEN 5
  WHEN 0 THEN 6 WHEN 1 THEN 7 WHEN 5 THEN 8 WHEN 8 THEN 9 END;
ALTER TABLE monthly_reward_configs ALTER COLUMN priority SET NOT NULL,
  ADD CONSTRAINT monthly_reward_configs_priority UNIQUE (priority) DEFERRABLE INITIALLY IMMEDIATE;  -- reorder in one transaction
CREATE UNIQUE INDEX index_monthly_reward_configs_on_metric_type ON monthly_reward_configs (metric_type);
UPDATE monthly_reward_configs SET processing = false WHERE processing;

-- one row per processed month
CREATE TABLE monthly_reward_runs (
  id            bigserial PRIMARY KEY,
  year          smallint    NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  month         smallint    NOT NULL CHECK (month BETWEEN 1 AND 12),
  source        varchar(8)  NOT NULL CHECK (source IN ('node', 'rails')),
  status        varchar(12) NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  attempts      smallint    NOT NULL DEFAULT 0,
  started_at    timestamptz,
  finished_at   timestamptz,
  last_error    text,
  configs       jsonb,          -- the configs used (prize, thresholds, cap, priority), for history
  stats         jsonb,          -- eligible students, winners per config, ...
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT monthly_reward_runs_month UNIQUE (year, month)
);
-- Rails already handled these months: never processed again.
INSERT INTO monthly_reward_runs (year, month, source, status, finished_at)
SELECT DISTINCT year, month, 'rails', 'completed', now() FROM (
  SELECT year, month FROM monthly_reward_allocations
  UNION SELECT last_processed_year, last_processed_month FROM monthly_reward_configs WHERE last_processed_year IS NOT NULL
) m;

-- allocations: one reward per student per month, the run, XP collection
ALTER TABLE monthly_reward_allocations
  ADD COLUMN run_id bigint REFERENCES monthly_reward_runs (id),
  ADD COLUMN collected_at timestamptz,               -- XP collected by the student (Node)
  ADD COLUMN accounts_event_point_id bigint;          -- the XP history row of that collection
CREATE UNIQUE INDEX index_monthly_reward_allocations_one_per_month ON monthly_reward_allocations (account_id, year, month);
CREATE INDEX index_monthly_reward_allocations_on_period ON monthly_reward_allocations (year, month);

-- (the event `monthly_reward_xp` is created by change 023)
```

Existing allocation statuses are kept (`pending 0`, `claimed 1`, `credited 2`): an XP prize is `pending` until collected,
then `credited` with `collected_at` and `accounts_event_point_id`. Historical Rails XP allocations stay `credited` with
no `collected_at` (decision 2: not credited; the API shows them as earned, with no collect button). Gifts keep
`pending → claimed` plus the existing `shipped_at`/`delivered_at` steps.

### 4.3 Duplicates and safety

- The unique `(account_id, year, month)` index is the last guard against a second reward, from Node **or** from Rails if
  its job was ever left on (Rails' `create!` would then fail and log, never duplicate).
- `monthly_reward_runs (year, month)` unique: two instances can't run a month twice; Rails months are pre-filled.
- XP collection locks the allocation row and checks `collected_at IS NULL`: a double tap credits once.

### 4.4 `verify.sql`

Columns, constraints and indexes exist; every config has a distinct priority; a `rails` run exists for every month with
allocations; no allocation has `collected_at` yet.

### 4.5 `down.sql` (undo)

Refused if Node has already written data that the undo would lose: any `node` run, any allocation with `run_id`,
`collected_at` or `accounts_event_point_id`, or any history row with the `monthly_reward_xp` event. Otherwise: drop the
two indexes, the three allocation columns, the runs table, the config constraint, index and two columns (the event row
belongs to 023 and stays). Rails data is never touched (the cleared `processing` flags are not restored: they were stuck).

### 4.6 Order of deployment

1. Keep the Rails `processing_monthly_rewards` Sidekiq job off (Rails is no longer running).
2. Run `check-before.sql`, resolve anything listed, apply `up.sql`, run `verify.sql`.
3. Deploy Node (APIs and Admin work; nothing is allocated while an active title has no thresholds).
4. Set thresholds in Admin (or Apply proposed settings) and review a Preview: the job gives last month within 10 minutes once
   every active title has them (or at once with "Process now").

---

## 5. XP tracking: step 1 (implemented and tested locally, 22 Dec; not committed, 023 not applied)

Goal: from now on **no XP reaches `total_xp` without a history row**, with one crediting path for the whole app.
Old data is not touched. Amounts, timing and app responses stay the same in this step.

### 5.1 `XpService` (one crediting path)

- `award(tx, accountId, key, metadata, description, creditOf?)` — unchanged: fixed-amount events, Shield
  rules, negative XP capped at the balance.
- **New** `awardReward(tx, accountId, key, amount, source, metadata?)` — variable amounts (prizes):
  - `amount` a positive whole number; `source = { type, id }` (the allocation the XP comes from);
  - never multiplied (refused for a key in `BOOSTED_XP_KEYS`);
  - history row: `xp = amount`, `metadata = { source_type, source_id, base_xp: amount, … }`, UTC time stamps;
  - if the event row is missing (change 023 not applied) it **fails** with `NEEDS_DB_CHANGE`, and the caller's
    transaction rolls back: XP is never credited without history.
- Both share one private step that locks the account row, inserts the history row and updates `total_xp` (never below
  0) and `learning_premium` (1000+), so the balance rule exists in one place only.

### 5.2 Flows moved onto `XpService`

| Flow | File | Today | After | Event key (XP) |
|---|---|---|---|---|
| Shadow fallback | `app-api/rewards/shadow-reward.service.ts` (+ the 3 callers pass their session) | `UPDATE accounts` directly, no history | `xp.award` (not multiplied), metadata = the session; response unchanged | `shadow_fallback_xp` (50) |
| Campaign XP prize | `app-api/campaign-arena/campaign-results.service.ts` (`givePrize`) | `UPDATE accounts`, no history | `xp.awardReward`, source = the allocation; still credited at results (status 4) | `campaign_reward_xp` (amount of the prize) |
| TIP XP prize | `admin/tip-rewards/tip-rewards.service.ts` (`finalize`) | `UPDATE accounts`, no history, `now()` time | `xp.awardReward`, source = the allocation; still credited at finalize | `tip_reward_xp` (amount of the prize) |
| Inactivity penalty | `app-api/accounts/login-effects.service.ts` | own insert + update, `created_at = now()` | `xp.award` (same cap at the balance, UTC time), once-per-absence check kept; a balance of 0 has nothing to take: no row (as before), and every case is logged (applied with its XP and history row id, already applied, or nothing to take) for audit | `week_of_inactivity` (−100) |
| Monthly XP prize | built in step 2 | – | `xp.awardReward` when the student taps Collect | `monthly_reward_xp` (amount of the prize) |

Duplicate protection stays where it is today and is now also visible in the history: Shadow fallback — the session's
`shadow_unlocked` (set in the same transaction); Campaign — results saved once per campaign (`leaderboard_finalized`,
the campaign row locked); TIP — allocation `pending → credited` under the competition lock and the "rewards changed"
check; penalty — the existing check. Every new history row carries `source_type` / `source_id` for audit.

### 5.3 Database change 023: XP history events (additive, small)

`db/changes/023-xp-history-events/` (`check-before.sql`, `up.sql`, `verify.sql`, `down.sql`) and a `DB_CHANGES.md`
section. It **only adds event rows** (when missing); no existing row is changed.

| Key | `xp` | `category_type` | Description |
|---|---|---|---|
| `shadow_fallback_xp` | 50 | 0 (achiever) | XP instead of a Shadow when every Shadow is unlocked |
| `campaign_reward_xp` | 0 | 3 (competition) | Campaign XP prize (the amount is on each history row) |
| `tip_reward_xp` | 0 | 3 (competition) | TIP XP prize (the amount is on each history row) |
| `monthly_reward_xp` | 0 | 0 (achiever) | Monthly reward XP collected (the amount is on each history row) |

- **check-before:** none of the 4 keys exists with another meaning; table owner.
- **verify:** each key exists once.
- **down:** deletes the 4 rows only if no history row uses them; otherwise refuses (history is never removed).
- `common/db-changes.ts`: a `xpHistoryEvents` check, as for earlier changes.
- Admin › Event Points shows the rows but their XP is not an Admin setting (added 22 Dec): `shadow_fallback_xp` is fixed
  at 50 (`FIXED_REWARD_XP`: the amount credited and the one the texts show; the API credits 50 even if the row were edited
  elsewhere) and any other value is refused; the three prize events must stay 0 (each prize sets its own amount).

**Order:** apply 023 **before** deploying step 1. Without it: a Shadow claim that would give the fallback answers 503
`NEEDS_DB_CHANGE` (rare: every Shadow already unlocked), campaign results wait and retry, TIP Finalize refuses with a
clear message. Nothing is ever credited without history.

### 5.4 Not changed in step 1

Old XP history and balances; event XP values; which keys are multiplied; Shield behaviour; lesson,
competition, goal, share and AHA flows (already tracked); API responses; Campaign and TIP prizes stay automatic (tap to
collect is step 3, with the FE).

### 5.5 Affected files

| Area | Files |
|---|---|
| XP | `apps/api/src/app-api/xp/xp.service.ts`, `app-api/app-api.module.ts` (export `XpService` for the Admin TIP service) |
| Flows | `app-api/rewards/shadow-reward.service.ts`, its callers in `puzzle-mix/puzzle-mix.service.ts`, `training-arena/training-arena.service.ts`, `weekly-challenge/weekly-challenge.service.ts`; `campaign-arena/campaign-results.service.ts`; `admin/tip-rewards/tip-rewards.service.ts`; `accounts/login-effects.service.ts` |
| DB | `db/changes/023-xp-history-events/*`, `common/db-changes.ts`, `docs/DB_CHANGES.md` |
| Tests | new `xp/xp.service.spec.ts` (awardReward: history, balance, premium, never boosted, missing event); unit fakes of the Shadow claim (puzzle-mix, training, weekly specs); e2e: `flows` / `collection` (fallback history), `campaign-arena` (prize history), `tip-competitions` (finalize history), `app-api` (penalty) — each asserts history = balance change |
| Docs | this document (§0–§1.4 updated after the change), `docs/APP_API.md` (XP section) |

Test harness: the e2e databases apply db changes up to 023.

---

## 6. Final audit of the XP system (read-only, 22 Dec, after step 1 and the Booster removal)

Method: searched the whole API code for every write of `accounts.total_xp` / `learning_premium` and every insert into
the XP history; traced each XP flow to its caller; ran the unit tests, the full e2e suite with and without change 023,
and the admin build.

### 6.1 One crediting path

| Check | Result |
|---|---|
| Code that changes `total_xp` or `learning_premium` | **only** `XpService.credit` (`app-api/xp/xp.service.ts`) |
| Code that inserts XP history rows | **only** `XpService.credit` |
| `credit` writes the history row and the balance | in the same transaction, the account row locked first (`award` / `awardReward`), so neither can exist without the other |
| Admin pages that could change XP | none: App Users shows XP read-only; Event Points edits event values (future credits), not balances |
| Callers | lesson answers and summary (`LessonService`), competition answers (`competition-run.awardCorrect`: Puzzle Mix, Training, Weekly, Periodic/Special), Training and arena entry, daily and streak goals (`streak.service`), shares, guest AHA, inactivity penalty (`award`); Shadow fallback, Campaign and TIP prizes (`awardReward`) |

**No XP balance update can happen in the 2.0 API without its history row.** (The Rails backend on the same database still
has old code paths that add XP without history; they stop mattering when the old app is retired.)

### 6.2 Every XP earning flow (§0 table, verified in code and tests)

All rows of §0 were traced to their call. Duplicate protection: item state + `requestId` (answers), once per micro-lesson
(`hasAward`), max 2 a day (Training entry), first attempt only (arena entry), once per day / per streak under an advisory
lock (goals), `share_records.reward_key` (shares), once per account (AHA), session `shadow_unlocked` + Puzzle Mix daily limit
(fallback), results built once per campaign with the campaign row locked (Campaign), allocation `pending → credited` under
the competition lock (TIP), once per absence (penalty). The e2e suite checks two Shadow claims at once (one credit), a
second TIP Finalize (no second credit) and campaign results built twice at once (built once).

### 6.3 Shield

| Check | Result |
|---|---|
| Claim | when all a Shield's Shadows are unlocked: one `account_shields` row, no XP |
| Activate | once per Shield, one running at a time, account row locked (two taps start one boost); stores `activated_at`, `active_until` (duration in India calendar days/weeks/months), `xp_multiplier` saved at activation (change 016; without it activation answers 503) |
| Multiplier | applied by `XpService.award` to learning/competing keys only, while `active_until` is in the future (the clock, not the flag); the saved multiplier (Rails activations: the Shield's) |
| History | multiplied rows keep `base_xp`, `xp_multiplier`, `boost: 'shield'`, `shield_id`, `account_shield_id` |
| Not multiplied | goals, shares, AHA, penalty, Shadow fallback, Campaign/TIP/monthly prizes (tested with a Shield running) |
| Booster | gone from the code; a Booster row in the database changes nothing (e2e) |

### 6.4 Without change 023 (tested: e2e suites run with 023 left out)

| Flow | Behaviour | Credited without history? |
|---|---|---|
| Shadow claim when every Shadow is unlocked | `503 NEEDS_DB_CHANGE`; the claim is undone and can be made again once 023 is applied | no |
| Periodic/Special results with an XP prize | the campaign's results are not built; logged and retried by the background check (every few minutes) until 023 is applied; campaigns without XP prizes are built | no |
| TIP Finalize with an XP prize | refused with 503; nothing is finalized | no |
| Every other XP flow | unchanged (their events already exist) | – |

So deploying without 023 is safe for data but **holds Campaign results and TIP Finalize**: apply 023 first.

### 6.5 Findings (1 and 2 resolved on 22 Dec; 3–5 for information)

1. ~~Event values edited in Admin~~ — **done (22 Dec)**: Admin › Event Points refuses to change the XP of
   `shadow_fallback_xp` (0, negative or any value other than 50) and keeps the three prize events at 0 (rule
   `admin/records/rules/gamification.ts`, e2e tested).
2. ~~Fixed "50 XP" texts~~ — **done (22 Dec)**: the fallback amount is fixed in code (`FIXED_REWARD_XP`, 50) and credited
   as that amount; the event row holds the same value and can't be changed in Admin, so texts, row and credit agree. A
   row edited outside the 2.0 Admin (old Rails admin or SQL) changes nothing (unit tested).
3. **The generic `duration` field type** of the Admin records was used only by Boosters; it stays (harmless, reusable).
4. **Campaign results retried every few minutes** while 023 is missing write one error log line each time per campaign.
5. **Rails still running** on the same database keeps its own untracked XP paths (old app). Out of scope for 2.0.

---

## 7. Step 2: monthly titles app API (implemented and tested locally, 22 Dec; not committed, 024 not applied)

Decisions (22 Dec): past Rails months show the actual prize only for titles the student earned (null otherwise; never
today's settings); the current month is selectable (`in_progress`, today's active settings); the job and the Admin thresholds
are step 2b (db change 025). APP_API.md "Monthly titles (Achievements)" documents the calls.

- **Module** `apps/api/src/app-api/achievements/` (controller, service, rules + spec, schemas, examples); registered in
  `app-api.module.ts`; tag "App - Achievements"; error codes `PERIOD_OUT_OF_RANGE`, `ALREADY_COLLECTED`; db check
  `monthlyRewardCollect` (024).
- **Account creation date**: the allowed range is the account's month (India time) to the current month; month, year and
  detail requests outside it are refused with the range; a year view starts at the account's month.
- **XP**: collect = one transaction, the allocation locked, `XpService.awardReward(monthly_reward_xp, amount = the prize,
  source MonthlyRewardAllocation)`, then `status 2`, `collected_at`, `accounts_event_point_id`. No other XP write; `xp.service.ts`
  and every Step 1 flow are unchanged. Rails XP prizes (`credited` by Rails, never added to `total_xp` by it) show as
  `credited_legacy`: earned, nothing to collect.
- **Gifts**: claim as TIP / arenas; status as Admin › claims (`monthlyClaimState`), so the app and Admin agree.
- **Popup**: `POST .../popup/seen` only sets `accounts.show_monthly_reward_popup = false`.
- **Db change 024**: `monthly_reward_allocations.collected_at`, `accounts_event_point_id`, index `(account_id, year, month)`.
  Without it, reading works and collect answers 503.
- **Tests**: `monthly-achievements.rules.spec.ts` (range and India-time edges, statuses, schemas and examples);
  `test/monthly-achievements.e2e-spec.ts` (13 tests, with and without 024).

---

## 8. Step 2b: monthly job and Admin thresholds (implemented and tested locally, 22 Dec; 025 applied and verified on the local DB `tedix_dev_baseline_20261210` only, not on Dev or production)

- **Rules** `app-api/achievements/monthly-job.rules.ts` (+ spec): the thresholds of each title (`CRITERIA`, with the §2c
  proposals as "proposed" values only: nothing is saved by default), their validation, the per-title score and ranking, and
  `selectWinners` (priority order, strict `winnerCount` cap, one reward per student per month, titles inactive or without
  valid thresholds skipped). Tie-breakers: the title's own (table below), then less time, earlier last session, account id.
- **Job** `app-api/achievements/monthly-job.service.ts`: every 10 minutes once 025 is applied and every active title has
  thresholds (`thresholds_missing` otherwise: nothing written, the month waits); only last month (India time), once (a `completed` run), under an advisory lock. One transaction writes the run
  (with the settings used and stats), the allocations (a copy of the prize; the gift's image attached; status pending: XP is
  collected by the student, §7; gifts claimed), the winners' popup flag and Rails' `last_processed_*`. A failure saves nothing,
  is recorded (`failed`, attempts, last error) and tried again up to 5 attempts; "Process now" in Admin goes on after that.
  No XP is credited by the job.
> **Superseded by §9 (22 Dec):** the titles' metrics, thresholds, winner counts and the "one reward per student per month" rule
> below were replaced. §8 keeps the job, Admin and app parts.

- **Counting** (as the data review, §2b): completed sessions by `completed_at` India time; Lessons, Puzzle Mix, Training
  Arena (arena_type 0, no campaign), Weekly Challenge; Periodic/Special Arena not counted; base XP of the answers; eligible =
  student role, verified, regular status, not blacklisted, not suspended on the run day, not a guest.

| Title | Score (metric_value) | Thresholds | Tie-breaker |
|---|---|---|---|
| Best Achiever | XP | minXp, minActiveDays | active days |
| Training Champion | training XP | minRuns, minXp | runs |
| Finest Weekly Challenger | weekly XP | minChallenges, minXp | challenges |
| Best Puzzle Mixer | Puzzle Mix XP | minRuns, minXp | runs |
| Performer of the Month | lesson XP | minLessons (distinct), minXp | first-try %, distinct lessons |
| Best Focused Student *(provisional)* | first-try % | minAnswers, minFirstTryPercent | answers |
| Improver of the Month *(provisional)* | growth % | minPreviousXp, minXp, minGrowthPercent | XP |
| Most Consistent | active days | minActiveDays | XP |
| Best Shadow Finder | Shadows unlocked | minShadows | the first to reach them |

- **Admin** `admin/monthly-job/` (`/admin/api/monthly_reward_job`: overview, `PUT configs/{id}/criteria`, `PUT order`,
  `GET preview`, `POST process`) and the **Job & thresholds** tab of Monthly Rewards (`monthlyJob.tsx`): the job's state, the
  titles with their order and thresholds (editor with "Use proposed values"), Preview, runs. The metric hints of the Admin
  pages now describe the 2.0 calculation ("Challenger of the Month" shown as Most Consistent).
- **App** (§7): for a month the 2.0 job processed, `prize`, `criteria` and `offered` come from the run's copy for every title
  (today's settings are still never used for past months); Rails months unchanged; the current month shows thresholds too.
- **Tests**: `monthly-job.rules.spec.ts`; `test/monthly-job.e2e-spec.ts` (thresholds and order in Admin, Preview saves nothing,
  off by default, a failure recorded and retried, two runs at once give the month once, India-time month edges, ineligible
  students and arena attempts not counted, the app shows the run's settings after a config change, XP collected through XpService).
- **Before turning it on**: docs/DB_CHANGES.md 025 "Turning the job on" (stop Rails' job first). Re-run the data review on
  production-like data and confirm concerns 1–2 of §2c (Training and Weekly XP) before activating those titles.

---

## 9. The nine monthly titles (agreed 22 Dec; implemented and tested locally, not committed)

Reviewed against Rails' `MonthlyMetricWinnerCalculator` (used as a reference only: its flaws are not kept). Each title is
decided **on its own**: a student who qualifies for several titles can win each of them in the same month; a title gives at most
its number of winners (counting those it already has in the month) and never the same student twice (unique index of 025).
Campaign competitions (Periodic and Special Arena) keep their own rewards: no title reads their sessions, attempts,
leaderboards or prizes, and a student can win both.

**What counts** (`monthly-job.service.ts` `students`, `monthly-job.rules.ts` `buildStudents`):
- Lessons (finished), Puzzle Mix, Training Arena (arena_type 0, no campaign) and Weekly Challenge sessions that **ended in
  the month (India time) by finishing or by the time limit**; exited sessions never. (The first version counted finished
  sessions only, which dropped most Training Arena runs: they end on the 5-minute clock. That explained the low Training XP
  of the data review.)
- Answers: the Rails attempt rows. **First try** = status 0 (correct, no hint) with no wrong answer before (retry 0);
  **correct** = status 0 or 1 (after a mistake or hint). XP = the answers' base XP (no joining or prize XP, no Shield).
- **Active day**: a day with an ended session that has at least one finished exercise. Month parts: days 1–7, 8–14, 15–21,
  22–end.
- Weekly Challenges belong to the month of their week's start; offered to a student = published for their country and
  grade, or played by them; solved = every exercise ends correct (as the Weekly Shadow).
- Eligible: student role, verified, regular status, not blacklisted, not suspended on the run day, not a guest.

| Order | Title | Purpose | Score (metric_value) | Must have (proposed) | Max winners | Ties after the score |
|---|---|---|---|---|---|---|
| 1 | Best Achiever | most learning achieved | XP of answers | 300 XP, 4 active days | 3 | first-try %, less time |
| 2 | Training Champion | best Training Arena player | correct answers (after a mistake = ½) | 4 runs, 30 correct, 60% accuracy | 3 | accuracy, less time |
| 3 | Finest Weekly Challenger | solves the weekly challenge week after week | challenges solved | 3 solved, at most 1 missed | 3 | solved at the first try, less time |
| 4 | Best Puzzle Mixer | strongest Puzzle Mix player | Puzzle Mix XP | 3 runs, 150 XP, 60% accuracy | 3 | accuracy, less time |
| 5 | Performer of the Month | best lesson results | average of each lesson's best grade (1–10) | 4 different lessons, average 8.0 | 3 | more lessons, lesson XP, less time |
| 6 | Best Focused Student | careful, focused work | % of exercises right at the first try | 80 exercises, 75%, 4 active days | 1 | more exercises, less time |
| 7 | Improver of the Month | got better | gain in first-try % on the month before (points) | 40 exercises each month, +10 points, 60% now, 3 active days | 1 | more exercises, less time |
| 8 | Most Consistent | learns regularly all month | active days | 8 active days, active in all 4 parts of the month | 3 | longest run of days, XP, less time |
| 9 | Best Shadow Finder | unlocks the most Shadows | Shadows unlocked | 3 Shadows | 1 | the first to reach them |

A remaining tie: the earlier last activity, then the smaller account id. Lesson grade = the app's grade (10 × first-try
correct ÷ exercises, 1 to 10). The thresholds and winner counts are Admin settings: **Apply proposed settings** (Admin ›
Monthly Rewards › Job & thresholds, `POST /admin/api/monthly_reward_job/apply-proposed`) writes these values and the order on
every configured title (prizes and Active unchanged); each stays editable. No title is "provisional" any more.

Rails' flaws not kept: Training Champion and Finest Weekly Challenger ranked raw XP (Weekly: one exercise a week, so everyone
tied at 10 XP); Best Focused Student counted Training Arena only with 3 answers; Improver used XP growth % from any base (10 →
30 XP = +200%); Challenger of the Month counted sessions; Performer ranked lesson XP (volume); Best Shadow Finder counted
campaign sessions.

Tests: `monthly-job.rules.spec.ts` (every title, building the month, several titles per student, caps); `test/monthly-job.e2e-spec.ts`
(10 tests: each title's winners from seeded activity, several titles for one student, time-up runs counted and exited runs and
campaign attempts not, India-time edges, Apply proposed settings, the same title twice refused).

## 10. Step 3: Competition Prizes and Monthly Prizes, one claim standard (implemented and tested locally, 22 Dec; 026 applied and verified on the local DB `tedix_dev_baseline_20261210` only, not on Dev or production)

Agreed with the FE developer (22 Dec): two prize sections in Achievements, two separate lists with the same claim rules.
APP_API.md "Competition Prizes and Monthly Prizes" has the calls.

| Section | Sources (own tables, own XP events) | Calls |
|---|---|---|
| Competition Prizes | Periodic Arena, Special Arena (`campaign_reward_allocations`, `campaign_reward_xp`), TIP (`tip_competition_reward_allocations`, `tip_reward_xp`) | `GET /me/competition-prizes`, `GET .../{prizeId}`, `POST .../{prizeId}/claim` (`prizeId` `periodic-55`, `special-7`, `tip-12`) |
| Monthly Prizes | monthly titles (`monthly_reward_allocations`, `monthly_reward_xp`) | `GET /me/monthly-prizes`, `GET .../{prizeId}`, `POST .../{prizeId}/claim` |
| Monthly Titles (unchanged) | which title was won, which month | `GET /me/achievements/monthly`: a claim never changes `earned` / `highlight` |

**The standard** (`app-api/prizes/prizes.rules.ts`, one claim service `PrizeClaimService` for every endpoint, old and new):

1. Allocation creates a **pending** prize only: no XP, no XP history row.
2. The student claims it. XP: in one transaction with the allocation locked, `XpService.awardReward` adds it to `total_xp` and writes
   **exactly one** history row (source = the allocation; never multiplied by a Shield); the allocation becomes credited with
   `credited_at` (026) / `collected_at` (024) and the history row's id. Before crediting, a history row of that allocation is looked
   for: if one exists, nothing is credited (`ALREADY_CLAIMED`). A physical prize: the delivery details, then ship and deliver in Admin
   after a parent's consent, as before.
3. A second claim or simultaneous taps: `409 ALREADY_CLAIMED`, nothing added.

**Competition XP and existing flows.** Claim-to-receive starts when db change 026 is applied (no server switch: Rails is no longer
running, 22 Dec). Before 026: arena results and TIP Finalize credit XP at once as before (listed as `credited`). With 026: they
allocate it pending (Finalize answers `waitingForClaim`); the arena result and TIP `myResult` show
`status: pending`, `canClaim: true` and the `prizeId`. XP credited before (status 4 without `credited_at`) is `credited` and can never
be claimed again. Pending XP that Rails left uncredited (status 0 in a finished competition) would become claimable: 026's
`check-before.sql` lists such rows.

**Statuses** (both lists): `to_claim`, `credited`, `claimed`, `shipped`, `delivered`, `not_claimable` (old Rails monthly XP marked
credited without the XP). **Paging**: waiting prizes first, then newest; `page` / `perPage` (≤ 50) with `total` / `hasMore`, and a
`summary` of everything waiting; the tab shows the first few with View all.

**Not in either list**: Weekly Challenge (it gives Shadows, not prizes) and the old Rails prize tables `gift_claims` /
`campaign_prize_allocations` (not used by the 2.0 API).

**Tested**: unit (`prizes.rules.spec.ts`: statuses, ids, filters, the switch, Swagger examples), e2e `prizes.e2e-spec.ts` (both lists,
filters, pages, every claim, double taps, other students, not-yet-public prizes, the older endpoints, Monthly Titles unchanged), and
claim mode in `campaign-arena.e2e-spec.ts` (results build) and `tip-competitions.e2e-spec.ts` (Finalize); 026's scripts on a scratch
database (docs/DB_CHANGES.md 026).
