/* ---------------------------------------------------------------------------
   Project Crescent — dependency-free i18n.

   Design notes (deliberate, do not "simplify" without reading):

   * Locale is an ACCOUNT-LEVEL preference. The server owns it (users.locale,
     PATCH /api/user/profile { locale }); this module keeps a localStorage
     mirror so the very first paint is already in the right language instead of
     flashing English until /me resolves.
   * English is the source of truth: `EN` below is the complete catalogue and
     every other locale is a DeepPartial of it, deep-merged over English at
     load time. A missing key therefore falls through to English rather than
     rendering a raw dot-path.
   * `t("a.b.c", { count })` interpolates `{{count}}`. Unknown keys return the
     key itself, which makes gaps obvious in QA without crashing the shell.
   * Setting a locale writes localStorage and <html lang/dir> synchronously (so
     a same-frame re-render is already correct), then PATCHes the server fire
     and forget. Offline / logged out: the PATCH is swallowed, the local
     preference still stands.
   * No provider? useI18n() falls back to English instead of throwing — the
     screenshot harness and isolated previews mount pages on their own.
   ------------------------------------------------------------------------- */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api } from "../api/client";
import { CATALOGUES } from "./locales";

/* --------------------------------------------------------------------------
   Locale tags
   ------------------------------------------------------------------------ */

export const LOCALES = [
  "en",
  "zh-Hant",
  "zh-Hans",
  "ja",
  "ko",
  "fr",
  "de",
  "es",
  "ru",
  "hi",
  "id",
  "th",
  "vi",
  "pt",
  "ar",
] as const;

export type Locale = (typeof LOCALES)[number];

export type Direction = "ltr" | "rtl";

export const DEFAULT_LOCALE: Locale = "en";

/** localStorage mirror of the account preference (first-paint cache). */
export const LOCALE_STORAGE_KEY = "crescent.locale";

const RTL_LOCALES: readonly Locale[] = ["ar"];

export function dirOf(locale: Locale): Direction {
  return RTL_LOCALES.includes(locale) ? "rtl" : "ltr";
}

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/* --------------------------------------------------------------------------
   Messages — nested groups, English is the source of truth
   ------------------------------------------------------------------------ */

export interface NavMessages {
  cockpit: string;
  board: string;
  /** The CalendarPage rendered as the chronology timeline. */
  chronology: string;
  calendar: string;
  workspace: string;
  vault: string;
  agents: string;
  people: string;
  settings: string;
  /** Bottom-nav captions: must stay <= 8 chars so they fit a 56px cell. */
  short: {
    cockpit: string;
    board: string;
    chronology: string;
    calendar: string;
    workspace: string;
    vault: string;
    agents: string;
    settings: string;
  };
  /** Hamburger + the left drawer it opens (peoples/settings live in there). */
  menu: string;
  closeMenu: string;
  sections: string;
  console: string;
  agentStatus: string;
  noAgents: string;
  active: string;
  /** "{{count}} agents" / "1 agent" — the sidebar/topbar count chip. */
  agentCount: string;
  agentCountOne: string;
  /** "{{count}} agents live" / "1 agent live" — the topbar's live count. */
  liveCount: string;
  liveCountOne: string;
  /** Mono kicker printed beside the page title in the 56px topbar. */
  kicker: {
    cockpit: string;
    board: string;
    chronology: string;
    workspace: string;
    vault: string;
    agents: string;
    people: string;
    settings: string;
  };
  /** ⌘K field placeholder. */
  jump: string;
  jumpAria: string;
  /** Palette empty/hint states and the kind chips. */
  jumpEmpty: string;
  jumpHint: string;
  jumpKind: {
    card: string;
    event: string;
    agent: string;
  };
  /** Sidebar brand kicker under the product name. */
  brandKicker: string;
  /** Sidebar floor status pill. */
  systemsNominal: string;
  systemsDegraded: string;
  /** Sidebar footer role line under the user name. */
  owner: string;
}

export interface CommonMessages {
  save: string;
  saving: string;
  cancel: string;
  delete: string;
  add: string;
  edit: string;
  close: string;
  search: string;
  loading: string;
  retry: string;
  yes: string;
  no: string;
}

export interface SettingsMessages {
  title: string;
  subtitle: string;
  nameTitle: string;
  first: string;
  middle: string;
  last: string;
  optional: string;
  shownAs: string;
  nameError: string;
  accountTitle: string;
  signedInAs: string;
  logout: string;
  aboutTitle: string;
  aboutBody: string;
  languageTitle: string;
  languageHint: string;
  timezoneTitle: string;
  timezoneHint: string;
  timezoneFollow: string;
  timezoneDetected: string;
  timezoneError: string;
  saved: string;
  /** Panel eyebrows (9px mono uppercase) — keep these SHORT: 1-2 words. */
  kickerProfile: string;
  kickerLocale: string;
  kickerTimezone: string;
  kickerSession: string;
  kickerBuild: string;
  /** Name-preview fallback when the account has no display name yet. */
  emailFallback: string;
}

export interface CockpitMessages {
  pendingTasks: string;
  upcoming: string;
  noEvents: string;
  refresh: string;
  loading: string;
  loadError: string;
  /** Memo Board panel + its pop-up title. */
  memoBoard: string;
  /** Board toolbar hint, pointer devices. */
  memoHintDesktop: string;
  /** Board toolbar hint, touch devices. */
  memoHintMobile: string;
  noMemos: string;
  /** Fallback title for a memo saved without one. */
  untitled: string;
  /** "+{{count}} more" — the + is rendered by the widget, not the catalogue. */
  moreMemos: string;
  selected: string;
  select: string;
  exitSelect: string;
  done: string;
  /** Empty board, pointer devices. */
  boardEmpty: string;
  /** Empty board, touch devices. */
  boardEmptyMobile: string;
  missionBoard: string;
  boardNothing: string;
  boardNoMatch: string;
  chronology: string;
  scheduled: string;
  chronologyEmpty: string;
  /** Telemetry panel heading on the cockpit. */
  telemetryPanel: string;
  /** Row tag on a calendar event. */
  event: string;
  today: string;
  tomorrow: string;
  memoLoadError: string;
  memoCreateError: string;
  memoSaveError: string;
  memoDeleteError: string;

  /* ---- Command Deck (variant A) ------------------------------------------
     The cockpit hero band, stat strip, flight plan, queue and telemetry. */
  /** aria-label of the hero band (time, date, moon). */
  heroAria: string;
  illuminated: string;
  nextFull: string;
  nextNew: string;
  nextUp: string;
  liveNow: string;
  inMinutes: string;
  inHoursMinutes: string;
  freeUntil: string;
  inSession: string;
  /** Stat strip labels + sub-lines. */
  statInFlight: string;
  statDueToday: string;
  statUnread: string;
  statCrew: string;
  statCards: string;
  statMsgs: string;
  /** Rebuilt strip: memo board, active agents, reminders today, new tasks. */
  statMemoBoard: string;
  statMemoHint: string;
  statActiveAgents: string;
  statActiveHint: string;
  statReminders: string;
  statRemindersEmpty: string;
  statNewTasks: string;
  statNewTasksHint: string;
  remindersTitle: string;
  remindersCardSource: string;
  remindersEventSource: string;
  remindersEmpty: string;
  memoBoardTitle: string;
  memoSelect: string;
  memoExitSelect: string;
  memoSelected: string;
  memoDelete: string;
  memoPinHint: string;
  memoPinHintMobile: string;
  memoBoardEmpty: string;
  memoBoardEmptyMobile: string;
  /** Flight plan. */
  flightPlan: string;
  blocksBooked: string;
  openCalendar: string;
  planEmpty: string;
  /** The four signal tiles. */
  tileBooked: string;
  tileFocus: string;
  tileCreated: string;
  unitTasks: string;
  tileCreatedWeek: string;
  tileLibrary: string;
  tileLastEnds: string;
  tileNoEvents: string;
  tileGapOne: string;
  tileGaps: string;
  tileEdited: string;
  unitPages: string;
  unitNotes: string;
  openBoard: string;
  openMissionControl: string;
  memoUpdated: string;
  memoNoneYet: string;
  /** Coarse relative stamps ("2h ago"). */
  agoNow: string;
  agoMinutes: string;
  agoHours: string;
  agoDay: string;
  agoDays: string;
  /** Empty day, in the hero and in the timeline. */
  dayOpenChip: string;
  dayOpenFree: string;
  nothingBooked: string;
  nothingBookedHint: string;
  /** The FREE tail row under the last block. */
  freeLabel: string;
  freeUntilLabel: string;
  freeMeta: string;
  hardDeadline: string;
  nowLabel: string;
  /** Memos list. */
  memos: string;
  newMemo: string;
  memoPlaceholder: string;
  memoEmpty: string;
  /** My queue. */
  myQueue: string;
  openCount: string;
  capturePlaceholder: string;
  /** The capture row is now My Queue's search bar. */
  searchPlaceholder: string;
  dueTodayAt: string;
  overdueBy: string;
  dueOn: string;
  unassigned: string;
  /* ---- the queue's own filter / priority-order controls (stage 22b) ---- */
  queueFilterAria: string;
  queueSortAria: string;
  queueShows: string;
  queueSorts: string;
  queueShowsAll: string;
  queueSortsNone: string;
  queueAttrStatus: string;
  queueAttrPriority: string;
  queueAttrDue: string;
  queueAttrAssigned: string;
  queueAttrCreated: string;
  queueAttrTitle: string;
  queueSaveError: string;
  queueFilterTitle: string;
  queueSortTitle: string;
  queueFilterNote: string;
  queueSortNote: string;
  queueEmpty: string;
  /** A search that matched no card at all. */
  searchEmpty: string;
  queuePresetPriorityDue: string;
  queuePresetDuePriority: string;
  queuePresetNewest: string;
  /** Telemetry widget. */
  telemetry: string;
  window24h: string;
  agentCalls: string;
  agentIdle: string;
  agentsLink: string;
  /** Kanban column labels — the queue's status pills. */
  column: {
    inbox: string;
    backlog: string;
    doing: string;
    in_progress: string;
    review: string;
    done: string;
  };
}

export interface AgentsMessages {
  title: string;
  register: string;
  lastSeen: string;
  scopes: string;
}

/** Calendar: three view labels, the month board, the day rail, the editor. */
export interface CalMessages {
  view: {
    month: string;
    week: string;
    agenda: string;
  };
  /** First-day-of-week switch in the calendar header. */
  weekStart: {
    label: string;
    monday: string;
    sunday: string;
    failed: string;
  };
  /** Week view's left filter panel. */
  week: {
    categories: string;
    categoriesHint: string;
  };
  month: {
    week: string;
    weekShort: string;
    eventsThisMonth: string;
    eventsThisMonthOne: string;
    booked: string;
    allDay: string;
    more: string;
    moreOne: string;
    dayEvents: string;
    dayEventsOne: string;
    emptyDay: string;
  };
  day: {
    allDay: string;
    free: string;
    now: string;
    addEvent: string;
    openDay: string;
    comingUp: string;
    taskReminder: string;
    noCategory: string;
    emptyDay: string;
  };
  editor: {
    newTitle: string;
    editTitle: string;
    titleLabel: string;
    titlePlaceholder: string;
    allDay: string;
    allDayOff: string;
    allDayOn: string;
    when: string;
    date: string;
    startDate: string;
    endDate: string;
    time: string;
    start: string;
    end: string;
    duration: string;
    tags: string;
    tagManage: string;
    tagNew: string;
    tagName: string;
    tagColour: string;
    tagQuick: string;
    tagNote: string;
    tagHint: string;
    tagSave: string;
    tagDelete: string;
    tagDeleteAsk: string;
    tagNameRequired: string;
    tagNameTaken: string;
    tagSaveFailed: string;
    notes: string;
    notesPlaceholder: string;
    moreTitle: string;
    type: string;
    typeEvent: string;
    typeReminder: string;
    typeDeadline: string;
    deleteLinkedTitle: string;
    deleteLinkedReminder: string;
    deleteLinkedDeadline: string;
    repeat: string;
    repeatNone: string;
    repeatDaily: string;
    repeatWeekly: string;
    repeatMonthly: string;
    repeatYearly: string;
    repeatUntil: string;
    timezone: string;
    save: string;
    endsBeforeStart: string;
    titleRequired: string;
    close: string;
  };
}

/** Workstation: the page tree, the document editor, the info rail, the block
    palette and the wording of the blocks themselves. */
export interface LinksMessages {
  title: string;
  attach: string;
  detach: string;
  detachConfirm: string;
  hintTwoWay: string;
  hintPage: string;
  noLinks: string;
  kindTask: string;
  kindPage: string;
  kindEvent: string;
  kindUrl: string;
  searchTask: string;
  searchPage: string;
  searchEvent: string;
  searchNothing: string;
  searching: string;
  urlLabel: string;
  urlPlaceholder: string;
  overflow: string;
}

export interface PeekFilesMessages {
  title: string;
  empty: string;
  add: string;
  dropHint: string;
  uploading: string;
  open: string;
  remove: string;
  openFile: string;
  removeFile: string;
}

export interface WsMessages {
  caps: string;
  title: string;
  newPage: string;
  pages: string;
  editor: string;
  pageInfo: string;
  findPage: string;
  noPages: string;
  noPagesHint: string;
  noMatch: string;
  pageCount: string;
  pageCountOne: string;
  pinned: string;
  results: string;
  newFolder: string;
  folderName: string;
  create: string;
  renameFolder: string;
  newPageInFolder: string;
  newSubfolder: string;
  moveFolderTo: string;
  deleteFolder: string;
  deleteFolderConfirm: string;
  folderEmpty: string;
  countPages: string;
  countPagesOne: string;
  countFolders: string;
  countFoldersOne: string;
  countPinned: string;
  pin: string;
  unpin: string;
  moveTo: string;
  nestUnder: string;
  topLevel: string;
  deletePage: string;
  renamePage: string;
  actionsFor: string;
  untitled: string;
  sections: {
    research: string;
    datasets: string;
    archive: string;
  };
  status: {
    draft: string;
    inProgress: string;
    done: string;
  };
  saved: string;
  savedJustNow: string;
  saving: string;
  notSaved: string;
  loading: string;
  loadError: string;
  addBlock: string;
  addBlockHint: string;
  browseHint: string;
  share: string;
  shareOff: string;
  pageActions: string;
  pickPage: string;
  pickPageHint: string;
  createFirst: string;
  noBlocks: string;
  noBlocksHint: string;
  nothingSelected: string;
  nothingSelectedHint: string;
  pageTitle: string;
  dragReorder: string;
  insertBelow: string;
  deleteConfirm: string;
  thisPage: string;
  collection: string;
  statusLabel: string;
  owner: string;
  tags: string;
  addTag: string;
  newTag: string;
  removeTag: string;
  files: string;
  noFiles: string;
  history: string;
  noHistory: string;
  linkedCards: string;
  nothingLinked: string;
  preview: string;
  editedBy: string;
  removeFile: string;
  justNow: string;
  minutesAgo: string;
  today: string;
  yesterday: string;
  metaEdited: string;
  historyCreated: string;
  historyEdited: string;
  words: string;
  wordsOne: string;
  filesCount: string;
  filesCountOne: string;
  linkTo: string;
  close: string;
  untitledEvent: string;
  pick: {
    page: string;
    task: string;
    event: string;
    nonePage: string;
    noneTask: string;
    noneEvent: string;
  };
  palette: {
    placeholder: string;
    none: string;
    tip: string;
    paragraph: string;
    paragraphHint: string;
    heading: string;
    headingHint: string;
    todo: string;
    todoHint: string;
    bullet: string;
    bulletHint: string;
    table: string;
    tableHint: string;
    attachment: string;
    attachmentHint: string;
    shortcut: string;
    shortcutHint: string;
    divider: string;
    dividerHint: string;
  };
  block: {
    checklistItem: string;
    listItem: string;
    writeSomething: string;
    markDone: string;
    markNotDone: string;
    attach: string;
    noFiles: string;
    open: string;
    remove: string;
    addTable: string;
    cell: string;
    addRow: string;
    header: string;
    colHeader: string;
    rowCol: string;
    sectionHeading: string;
    addFile: string;
    anotherFile: string;
    dropHint: string;
    sizeHint: string;
  };
}

export interface StateMessages {
  ringLabel: string;
  ringHelp: string;
  holds: string;
  holdsOne: string;
  moveLabel: string;
  destEntry: string;
  delHelp: string;
  onlyState: string;
  deleteState: string;
  movedCards: string;
  movedOne: string;
  stateDeleted: string;
  editorHint: string;
}

export interface SheetMessages {
  filterTitle: string;
  sortTitle: string;
  esc: string;
  match: string;
  all: string;
  any: string;
  ofThese: string;
  and: string;
  or: string;
  addRule: string;
  addGroup: string;
  addSort: string;
  clear: string;
  apply: string;
  presets: string;
  asc: string;
  desc: string;
  removeRule: string;
  removeGroup: string;
  removeSort: string;
  moveUp: string;
  moveDown: string;
  combineAria: string;
  summaryEmpty: string;
  ruleNeedsValue: string;
  presetPriorityDue: string;
  presetDuePriority: string;
  presetNewest: string;
  /** The cockpit queue's own sheets — same module, queue-specific titles. */
  queueFilterTitle: string;
  queueSortTitle: string;
  queueFilterNote: string;
  queueSortNote: string;
}

export interface RecurMessages {
  /* split menu (27a) */
  caretAria: string;
  menuAria: string;
  menuNew: string;
  menuRecurring: string;
  /* popup (27b) */
  title: string;
  badge: string;
  taskLabel: string;
  taskPlaceholder: string;
  taskRequired: string;
  repeatsLabel: string;
  everyLabel: string;
  stepDown: string;
  stepUp: string;
  unitDay: string;
  unitDays: string;
  unitWeek: string;
  unitWeeks: string;
  unitMonth: string;
  unitMonths: string;
  unitYear: string;
  unitYears: string;
  weekdayGroup: string;
  monthlyLabel: string;
  monthlyOnDate: string;
  monthlyOnWeekday: string;
  monthlyDateHint: string;
  remindLabel: string;
  remindNever: string;
  remindAtCreation: string;
  /** RETIRED (superseded by remindPreset1d/1w): kept optional so the 16
   *  locale files that still carry them stay type-valid — they cannot be
   *  deleted from the interface without breaking `npx tsc` in files this
   *  task is not allowed to edit. Nothing reads them any more. */
  remind1dBefore?: string;
  remind1wBefore?: string;
  remindHint: string;
  deadlineLabel: string;
  deadlineNone: string;
  deadline1d: string;
  deadline3d: string;
  deadline1w: string;
  deadlineHint: string;
  endsLabel: string;
  endsNever: string;
  endsOnDate: string;
  untilPlaceholder: string;
  untilInvalid: string;
  previewLabel: string;
  previewCreates: string;
  everyDay: string;
  everyDays: string;
  everyWeekday: string;
  everyWeeksOn: string;

  everyMonth: string;
  everyMonths: string;
  everyMonthWeekday: string;
  everyYear: string;
  everyYears: string;
  previewFirst: string;
  previewRemindAt: string;
  previewRemind1d?: string;
  previewRemind1w?: string;
  previewDue: string;
  previewEndsNever: string;
  previewEndsUntil: string;
  whereLabel?: string;
  whereBody?: string;
  footNote: string;
  create: string;
  creating: string;
  createFailed: string;
  rolledBack: string;
  createdButFailed: string;

  /* --- spec §5 NEW: group headers --- */
  groupCard: string;
  groupSchedule: string;
  groupAlerts: string;

  /* --- spec §5 NEW: destination lane (replaces the retired pill) --- */
  laneLabel: string;
  laneHint: string;
  laneAria: string;
  laneOnlyOne: string;
  laneNone: string;
  createNoLane: string;

  /* --- spec §5 NEW: timing block (start date + time of day) --- */
  timeLabel: string;
  startLabel: string;
  timeAria: string;
  startAria: string;
  timeHint: string;
  timeInvalid: string;
  startInvalid: string;

  /* --- spec §5 NEW: offset control (number + unit + direction) --- */
  remindPreset1d: string;
  remindPreset1w: string;
  remindOffsetAria: string;
  deadlineOffsetAria: string;
  offsetValueAria: string;
  offsetUnitAria: string;
  offsetDirectionAria: string;
  offsetBefore: string;
  offsetAfter: string;
  unitMinute: string;
  unitMinutes: string;
  unitHour: string;
  unitHours: string;
  offsetInvalid: string;
  warnRemindAfterDue: string;

  /* --- spec §5 NEW: ends / a11y labels / preview --- */
  untilAria: string;
  endsHint: string;
  untilBeforeStart: string;
  intervalAria: string;
  ordinalAria: string;
  weekdayAria: string;
  previewRemind: string;
}

export interface Messages {
  nav: NavMessages;
  common: CommonMessages;
  settings: SettingsMessages;
  cockpit: CockpitMessages;
  agents: AgentsMessages;
  cal: CalMessages;
  ws: WsMessages;
  links: LinksMessages;
  peekFiles: PeekFilesMessages;
  state: StateMessages;
  sheet: SheetMessages;
  recur: RecurMessages;
}

/** Recursive partial: a locale only has to carry the keys it really translates. */
export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]>;
};

export type LocaleMessages = DeepPartial<Messages>;

export type TParams = Record<string, string | number>;

/** The English catalogue: every key, never partial. */
export const EN: Messages = {
  nav: {
    cockpit: "Cockpit",
    board: "Mission Control",
    chronology: "Chronology",
    calendar: "Calendar",
    workspace: "Workstation",
    vault: "Vault",
    agents: "Agents",
    people: "People",
    settings: "System Control",
    short: {
      cockpit: "Cockpit",
      board: "Mission",
      chronology: "Chrono",
      calendar: "Calendar",
      workspace: "Station",
      vault: "Vault",
      agents: "Agents",
      settings: "Setup",
    },
    menu: "Menu",
    closeMenu: "Close menu",
    sections: "Sections",
    console: "Console",
    agentStatus: "Agent status",
    noAgents: "No agents registered",
    active: "Active",
    agentCount: "{{count}} agents",
    agentCountOne: "1 agent",
    liveCount: "{{count}} agents live",
    liveCountOne: "1 agent live",
    kicker: {
      cockpit: "Dashboard",
      board: "Task Board",
      chronology: "Calendar",
      workspace: "Documents",
      vault: "Credential Management",
      agents: "API/MCP Integrations",
      people: "Crew",
      settings: "Settings",
    },
    jump: "Jump to card, event or agent",
    jumpAria: "Search cards, events and agents",
    jumpEmpty: "No matches",
    jumpHint: "Keep typing — two characters minimum",
    jumpKind: {
      card: "Card",
      event: "Event",
      agent: "Agent",
    },
    brandKicker: "Command deck",
    systemsNominal: "Systems nominal",
    systemsDegraded: "Agent link down",
    owner: "Owner",
  },
  common: {
    save: "Save",
    saving: "Saving…",
    cancel: "Cancel",
    delete: "Delete",
    add: "Add",
    edit: "Edit",
    close: "Close",
    search: "Search",
    loading: "Loading…",
    retry: "Retry",
    yes: "Yes",
    no: "No",
  },
  settings: {
    title: "System Control",
    subtitle: "Console configuration",
    nameTitle: "Your name",
    first: "First",
    middle: "Middle",
    last: "Last",
    optional: "optional",
    shownAs: "Shown as:",
    nameError: "Could not save your name.",
    accountTitle: "Account",
    signedInAs: "Signed in as",
    logout: "Log out",
    aboutTitle: "About",
    aboutBody:
      "Project Crescent Phase 1: backend and shell. More settings in later phases.",
    languageTitle: "Language",
    languageHint: "Applies to this account everywhere you sign in.",
    timezoneTitle: "Default timezone",
    timezoneHint: "Events and reminders open in this zone. Clear it to follow whatever device you are on.",
    timezoneFollow: "Follow this browser",
    timezoneDetected: "This browser is {{zone}}",
    timezoneError: "Could not save your timezone.",
    saved: "Saved",
    kickerProfile: "profile",
    kickerLocale: "locale",
    kickerTimezone: "timezone",
    kickerSession: "session",
    kickerBuild: "build",
    emailFallback: "your email",
  },
  cockpit: {
    pendingTasks: "Pending tasks",
    upcoming: "Upcoming",
    noEvents: "Nothing scheduled",
    refresh: "Refresh",
    loading: "Loading cockpit…",
    loadError: "Failed to load cockpit data.",
    memoBoard: "Memo Board",
    memoHintDesktop:
      "Drag stickers to place them · click to edit — first line becomes the title",
    memoHintMobile: "Tap + to add a memo · × on a card deletes it instantly",
    noMemos: "No memos yet",
    untitled: "Untitled",
    moreMemos: "{{count}} more",
    selected: "{{count}} selected",
    select: "Select",
    exitSelect: "Exit select",
    done: "Done",
    boardEmpty: "Click anywhere on this board to pin a note there.",
    boardEmptyMobile: "Tap + above to add your first memo.",
    missionBoard: "Mission Control",
    boardNothing: "Nothing open. Done cards don’t show here.",
    boardNoMatch: "No cards match the current filters.",
    chronology: "Chronology",
    scheduled: "{{count}} scheduled",
    chronologyEmpty: "No events in the pipeline.",
    telemetryPanel: "Telemetry",
    event: "Event",
    today: "Today",
    tomorrow: "Tomorrow",
    memoLoadError: "Failed to load memos.",
    memoCreateError: "Could not create memo.",
    memoSaveError: "Could not save memo.",
    memoDeleteError: "Could not delete memo.",

    /* ---- Command Deck (variant A) ---- */
    heroAria: "Time, date and moon",
    illuminated: "{{pct}}% illuminated",
    nextFull: "Full · {{date}}",
    nextNew: "New · {{date}}",
    nextUp: "Next up",
    liveNow: "live now",
    inMinutes: "in {{count}}m",
    inHoursMinutes: "in {{hours}}h {{minutes}}m",
    freeUntil: "Focus window · free until {{time}}",
    inSession: "In session · until {{time}}",
    statInFlight: "In flight",
    statDueToday: "Due today",
    statUnread: "Unread signals",
    statCrew: "Crew online",
    statCards: "cards",
    statMsgs: "msgs",
    /* Command Deck stat strip (rebuilt): memo board + agents + reminders + week */
    statMemoBoard: "Memo board",
    statMemoHint: "Tap to open board",
    statActiveAgents: "Active agents",
    statActiveHint: "active {{window}}",
    statReminders: "Reminders today",
    statRemindersEmpty: "No reminders today.",
    statNewTasks: "New tasks this week",
    statNewTasksHint: "{{count}} this week",
    remindersTitle: "Reminders today",
    remindersCardSource: "Card",
    remindersEventSource: "Event",
    remindersEmpty: "No reminders today.",
    memoBoardTitle: "Memo board",
    memoSelect: "Select",
    memoExitSelect: "Exit select",
    memoSelected: "{{count}} selected",
    memoDelete: "Delete",
    memoPinHint: "Drag to place · double-click to edit — first line becomes the title",
    memoPinHintMobile: "Tap a memo to edit · + adds one",
    memoBoardEmpty: "Click anywhere on the board to place one.",
    memoBoardEmptyMobile: "Tap + above to add your first memo.",
    flightPlan: "Today’s flight plan",
    blocksBooked: "{{hours}}h {{minutes}}m booked",
    openCalendar: "Open Chronology",
    planEmpty: "Nothing on the flight plan today.",
    tileBooked: "Booked today",
    tileFocus: "Focus left",
    tileCreated: "Tasks created",
    unitTasks: "tasks",
    tileCreatedWeek: "{{count}} this week",
    tileLibrary: "Library",
    tileLastEnds: "{{count}} blocks · last ends {{time}}",
    tileNoEvents: "No events today",
    tileGapOne: "1 gap unbooked before midnight",
    tileGaps: "{{count}} gaps unbooked before midnight",
    tileEdited: "{{edited}} edited this week · {{files}} files",
    unitPages: "pages",
    unitNotes: "notes",
    openBoard: "Open board ↗",
    openMissionControl: "Open Mission Control →",
    memoUpdated: "updated {{when}}",
    memoNoneYet: "none yet",
    agoNow: "just now",
    agoMinutes: "{{count}}m ago",
    agoHours: "{{count}}h ago",
    agoDay: "1 day ago",
    agoDays: "{{count}} days ago",
    dayOpenChip: "day open",
    dayOpenFree: "Day open · no blocks booked",
    nothingBooked: "Nothing booked today",
    nothingBookedHint: "Add an event from the calendar, or leave the day open.",
    freeLabel: "Free",
    freeUntilLabel: "Open until {{time}}",
    freeMeta: "{{duration}} unbooked before midnight",
    hardDeadline: "Hard deadline",
    nowLabel: "NOW {{time}}",
    memos: "Memos",
    newMemo: "New memo",
    memoPlaceholder: "Capture a memo…",
    memoEmpty: "No memos yet.",
    myQueue: "My queue",
    openCount: "{{count}} open",
    capturePlaceholder: "Capture a card or memo…",
    searchPlaceholder: "Search cards…",
    dueTodayAt: "Due today {{time}}",
    overdueBy: "Overdue {{duration}}",
    dueOn: "Due {{date}}",
    unassigned: "unassigned",
    /* ---- the queue's rule controls (stage 22b) ---- */
    queueFilterAria: "Queue filter — what shows here",
    queueSortAria: "Queue sort — priority order",
    queueShows: "shows:",
    queueSorts: "sorts:",
    queueShowsAll: "every card",
    queueSortsNone: "board order",
    queueAttrStatus: "State",
    queueAttrPriority: "Priority",
    queueAttrDue: "Due",
    queueAttrAssigned: "Assigned",
    queueAttrCreated: "Created",
    queueAttrTitle: "Title",
    queueSaveError: "Rules not saved — the queue kept the rules it already had.",
    queueFilterTitle: "Queue · what shows here",
    queueSortTitle: "Queue · priority order",
    queueFilterNote:
      "Applies to this widget only — the board keeps its own rules. The default shows every card that isn't finished.",
    queueSortNote:
      'The queue lists every matching card in this order — scroll for more. "{{open}} open" counts them all.',
    queueEmpty: "No cards match these queue rules.",
    searchEmpty: "No cards match.",
    queuePresetPriorityDue: "Priority → Due",
    queuePresetDuePriority: "Due → Priority",
    queuePresetNewest: "Newest first",
    telemetry: "Telemetry",
    window24h: "24h",
    agentCalls: "{{count}} calls",
    agentIdle: "idle",
    agentsLink: "Agents →",
    column: {
      inbox: "Inbox",
      backlog: "Backlog",
      doing: "In progress",
      in_progress: "In progress",
      review: "In review",
      done: "Done",
    },
  },
  agents: {
    title: "Agents",
    register: "Register agent",
    lastSeen: "Last seen",
    scopes: "Access",
  },
  cal: {
    view: {
      month: "Month",
      week: "Week",
      agenda: "Agenda",
    },
    weekStart: {
      label: "Week starts",
      monday: "Monday",
      sunday: "Sunday",
      failed: "Could not save the first day of the week.",
    },
    week: {
      categories: "Categories",
      categoriesHint: "Tick to show in the week",
    },
    month: {
      week: "Week {{n}}",
      weekShort: "Wk",
      eventsThisMonth: "{{count}} events this month",
      eventsThisMonthOne: "1 event this month",
      booked: "{{label}} booked",
      allDay: "All-day",
      more: "+{{count}} more",
      moreOne: "+1 more",
      dayEvents: "{{count}} events",
      dayEventsOne: "1 event",
      emptyDay: "Nothing scheduled",
    },
    day: {
      allDay: "All-day",
      free: "Free {{label}}",
      now: "Now",
      addEvent: "Add event",
      openDay: "Open day",
      comingUp: "Coming up",
      taskReminder: "Task",
      noCategory: "Unfiled",
      emptyDay: "Nothing scheduled",
    },
    editor: {
      newTitle: "New event",
      editTitle: "Edit event",
      titleLabel: "Title",
      titlePlaceholder: "Event title",
      allDay: "All-day",
      allDayOff: "No",
      allDayOn: "Has start + end times",
      when: "When",
      date: "Date",
      startDate: "Start date",
      endDate: "End date",
      time: "Time",
      start: "Start",
      end: "End",
      duration: "{{label}} long",
      tags: "Tags",
      tagManage: "Manage",
      tagNew: "＋ New tag",
      tagName: "Name",
      tagColour: "Colour",
      tagQuick: "Quick",
      tagNote: "Accepts a hex ref (#f59e0b) or an RGB ref (rgb(245, 158, 11)) — either one.",
      tagHint: "One tag per event. New and edited tags are available to every event.",
      tagSave: "Save tag",
      tagDelete: "Delete tag",
      tagDeleteAsk: "Delete “{{name}}”? Events keep their colour.",
      tagNameRequired: "Enter a name for this tag.",
      tagNameTaken: "That name is already used: {{name}}",
      tagSaveFailed: "That tag could not be saved.",
      notes: "Notes",
      notesPlaceholder: "Context, links, who is coming",
      moreTitle: "Repeat, reminders & timezone",
      type: "Type",
      typeEvent: "Event",
      typeReminder: "Reminder",
      typeDeadline: "Deadline",
      deleteLinkedTitle: "Delete linked item",
      deleteLinkedReminder:
        "Deleting this reminder will also clear the reminder on “{{title}}”.",
      deleteLinkedDeadline:
        "Deleting this deadline will also clear the due date on “{{title}}”.",
      repeat: "Repeat",
      repeatNone: "Once",
      repeatDaily: "Daily",
      repeatWeekly: "Weekly",
      repeatMonthly: "Monthly",
      repeatYearly: "Yearly",
      repeatUntil: "Until",
      timezone: "Timezone",
      save: "Save event",
      endsBeforeStart: "The end time is before the start time.",
      titleRequired: "Give the event a title first.",
      close: "Close editor",
    },
  },
  ws: {
    caps: "Workstation",
    title: "Studio",
    newPage: "New page",
    pages: "Pages",
    editor: "Editor",
    pageInfo: "Page info",
    findPage: "Find a page…",
    noPages: "No pages yet",
    noPagesHint: "Create the first page to start a document.",
    noMatch: "No pages match “{{q}}”.",
    pageCount: "{{count}} pages · {{pinned}} pinned",
    pageCountOne: "1 page · {{pinned}} pinned",
    pinned: "Pinned",
    results: "Results",
    newFolder: "Folder",
    folderName: "Folder name",
    create: "Create",
    renameFolder: "Rename folder",
    newPageInFolder: "New page in folder",
    newSubfolder: "New subfolder",
    moveFolderTo: "Move folder to…",
    deleteFolder: "Delete folder",
    deleteFolderConfirm: "“{{name}}” is removed. Its pages and subfolders move up one level — nothing is deleted.",
    folderEmpty: "No pages in this folder yet",
    countPages: "{{count}} pages",
    countPagesOne: "1 page",
    countFolders: "{{count}} folders",
    countFoldersOne: "1 folder",
    countPinned: "{{count}} pinned",
    pin: "Pin to top",
    unpin: "Unpin from top",
    moveTo: "Move to",
    nestUnder: "Nest under",
    topLevel: "Top level",
    deletePage: "Delete page",
    renamePage: "Rename this page",
    actionsFor: "Actions for {{title}}",
    untitled: "Untitled",
    sections: {
      research: "Research",
      datasets: "Datasets",
      archive: "Archive",
    },
    status: {
      draft: "Draft",
      inProgress: "In progress",
      done: "Done",
    },
    saved: "✓ Saved {{when}}",
    savedJustNow: "✓ Saved just now",
    saving: "Saving…",
    notSaved: "Not saved — the next keystroke retries",
    loading: "Loading…",
    loadError: "The workstation could not load: {{error}}",
    addBlock: "Add a block",
    addBlockHint: "Add a block — text, list, table, file or link",
    browseHint: "/ to browse",
    share: "Share",
    shareOff: "Share (not available yet)",
    pageActions: "Page actions",
    pickPage: "Pick a page on the left",
    pickPageHint: "The tree on the left holds every document in this workstation.",
    createFirst: "Create the first page and start writing.",
    noBlocks: "No blocks yet — add the first one",
    noBlocksHint: "Start with text, or drop in a table, a file or a link.",
    nothingSelected: "Nothing selected",
    nothingSelectedHint: "Pick a page to see its details.",
    pageTitle: "Page title",
    dragReorder: "Drag to reorder",
    insertBelow: "Insert a block below",
    deleteConfirm: "“{{title}}” and its blocks will be removed. Files stay in the workstation until you remove them.",
    thisPage: "This page",
    collection: "Collection",
    statusLabel: "Status",
    owner: "Owner",
    tags: "Tags",
    addTag: "＋ tag",
    newTag: "New tag",
    removeTag: "Remove tag {{tag}}",
    files: "Files ({{count}})",
    noFiles: "No files yet",
    history: "History",
    noHistory: "No history yet",
    linkedCards: "Linked cards",
    nothingLinked: "Nothing linked yet",
    preview: "Preview {{name}}",
    editedBy: "Edited by {{name}}",
    removeFile: "Remove {{name}}",
    justNow: "just now",
    minutesAgo: "{{count}} min ago",
    today: "today",
    yesterday: "yesterday",
    metaEdited: "Edited {{when}} by {{name}}",
    historyCreated: "Created by {{name}}",
    historyEdited: "Edited by {{name}}",
    words: "{{count}} words",
    wordsOne: "1 word",
    filesCount: "{{count}} files",
    filesCountOne: "1 file",
    linkTo: "Link to",
    close: "Close",
    untitledEvent: "Untitled event",
    pick: {
      page: "Pages",
      task: "Cards",
      event: "Events",
      nonePage: "No other pages yet.",
      noneTask: "No cards yet.",
      noneEvent: "No events yet.",
    },
    palette: {
      placeholder: "What do you want to add?",
      none: "Nothing matches — try “text” or “table”",
      tip: "Tip: type / anywhere on the page to open this list",
      paragraph: "Text",
      paragraphHint: "Just start typing",
      heading: "Heading",
      headingHint: "Breaks a page into sections",
      todo: "To-do",
      todoHint: "A checklist with boxes",
      bullet: "Bulleted list",
      bulletHint: "Plain lists of points",
      table: "Table",
      tableHint: "Rows and columns, editable",
      attachment: "File",
      attachmentHint: "Attach a PDF, sheet or image",
      shortcut: "Link to…",
      shortcutHint: "A card, event or another page",
      divider: "Divider",
      dividerHint: "A thin line between sections",
    },
    block: {
      checklistItem: "Checklist item",
      listItem: "List item",
      writeSomething: "Write something…",
      markDone: "Mark as done",
      markNotDone: "Mark as not done",
      attach: "Attach",
      noFiles: "No files in this block",
      open: "Open",
      remove: "Remove",
      addTable: "Add a table",
      cell: "Cell",
      addRow: "Add row",
      header: "Header",
      colHeader: "Column {{n}} header",
      rowCol: "Row {{r}} column {{c}}",
      sectionHeading: "Section heading",
      addFile: "＋ add a file",
      anotherFile: "＋ another file",
      dropHint: "drop a PDF, sheet or image here · 25 MB each",
      sizeHint: "{{count}} files · 25 MB each",
    },
  },
  links: {
    title: "Links",
    attach: "＋ Attach",
    detach: "Remove link",
    detachConfirm: "Confirm remove",
    hintTwoWay:
      "Two-way — attach once and the task, the page and the event all show the link back.",
    hintPage: "Two-way — each of those shows this page back.",
    noLinks: "No links yet.",
    kindTask: "Task",
    kindPage: "Page",
    kindEvent: "Event",
    kindUrl: "URL",
    searchTask: "Search tasks…",
    searchPage: "Search pages…",
    searchEvent: "Search events…",
    searchNothing: "Nothing found.",
    searching: "Searching…",
    urlLabel: "Label",
    urlPlaceholder: "https://…",
    overflow: "+{{count}}",
  },
  /* Card detail — the Files chip beside Links. */
  peekFiles: {
    title: "Files",
    empty: "No files yet",
    add: "＋ add files",
    dropHint: "drop images, PDFs or documents here · 25 MB each",
    uploading: "uploading…",
    open: "open",
    remove: "Remove file",
    openFile: "Open {{name}}",
    removeFile: "Remove {{name}}",
  },
  /* Mission board — the state editor's completion ring and the delete-state
     destination dialog (stage 17). The delete strings never assume Inbox:
     `{{state}}` always carries whichever state the runtime rule chose. */
  state: {
    ringLabel: "Completion ring",
    ringHelp:
      "How full the gauge reads in a card's Mission brief. A state you create starts at 0% — set what this one means.",
    holds: "{{state}} holds {{count}} cards.",
    holdsOne: "{{state}} holds {{count}} card.",
    moveLabel: "Move them to",
    destEntry: "where new cards land",
    delHelp:
      "Cards keep their text, links and comments — only the lane disappears. Nothing moves until you pick a destination.",
    onlyState: "This is the board's only state — create another first.",
    deleteState: "Delete state",
    movedCards: "{{count}} cards moved to {{state}}.",
    movedOne: "{{count}} card moved to {{state}}.",
    stateDeleted: "State “{{state}}” deleted.",
    editorHint: "Deleting a state asks where its cards go — order is applied immediately.",
  },
  /* Mission board — the filter and sort settings sheets (stage 18). */
  sheet: {
    filterTitle: "Filter · this tab",
    sortTitle: "Sort · this tab",
    esc: "esc",
    match: "Match",
    all: "ALL",
    any: "ANY",
    ofThese: "of these",
    and: "AND",
    or: "OR",
    addRule: "+ rule",
    addGroup: "+ group",
    addSort: "+ Add sort rule",
    clear: "Clear",
    apply: "Apply",
    presets: "Presets",
    asc: "asc",
    desc: "desc",
    removeRule: "Remove rule",
    removeGroup: "Remove group",
    removeSort: "Remove sort rule",
    moveUp: "Move up",
    moveDown: "Move down",
    combineAria: "Combine filter rules with",
    summaryEmpty: "No rules yet — every card shows",
    ruleNeedsValue: "{{count}} rule(s) need a value",
    presetPriorityDue: "Priority → Due",
    presetDuePriority: "Due → Priority",
    presetNewest: "Newest first",
    queueFilterTitle: "Queue · what shows here",
    queueSortTitle: "Queue · priority order",
    queueFilterNote: "Applies to this widget only — the board keeps its own rules.",
    queueSortNote: "The queue lists the first 4 cards in this order — '3 open' counts them all.",
  },
  /* Mission board — the recurring-task split menu (27a) and popup (27b). */
  recur: {
    caretAria: "More task types",
    menuAria: "Add task options",
    menuNew: "New task",
    menuRecurring: "Add recurring task",
    title: "Add recurring task",
    badge: "Recurring",
    taskLabel: "Task",
    taskPlaceholder: "Weekly ops review",
    taskRequired: "Give the task a name first.",
    repeatsLabel: "Repeats",
    everyLabel: "Every",
    stepDown: "Decrease",
    stepUp: "Increase",
    unitDay: "day",
    unitDays: "days",
    unitWeek: "week",
    unitWeeks: "weeks",
    unitMonth: "month",
    unitMonths: "months",
    unitYear: "year",
    unitYears: "years",
    weekdayGroup: "Repeat weekday",
    monthlyLabel: "Monthly",
    monthlyOnDate: "On a date",
    monthlyOnWeekday: "On a weekday",
    monthlyDateHint: "Keeps the date of this first card.",
    remindLabel: "Remind",
    remindNever: "Never",
    remindAtCreation: "At creation",
    remindHint: "Pick a preset or type any offset. Measured from the creation instant.",
    deadlineLabel: "Deadline",
    deadlineNone: "None",
    deadline1d: "1 day",
    deadline3d: "3 days",
    deadline1w: "1 week",
    deadlineHint: "Any offset after creation. Presets are shortcuts.",
    endsLabel: "Ends",
    endsNever: "Never",
    endsOnDate: "On a date",
    untilPlaceholder: "YYYY-MM-DD",
    untilInvalid: "Use YYYY-MM-DD, for example 2026-12-31.",
    previewLabel: "Preview",
    previewCreates: "Creates a card",
    everyDay: "every day",
    everyDays: "every {{count}} days",
    everyWeekday: "every {{weekday}}",
    everyWeeksOn: "every {{count}} weeks on {{weekday}}",
    everyMonth: "every month on the same date",
    everyMonths: "every {{count}} months, same date",
    everyMonthWeekday: "every month on the {{ordinal}} {{weekday}}",
    everyYear: "every year",
    everyYears: "every {{count}} years",
    previewFirst: "first one {{date}}",
    previewRemindAt: "reminded at creation",
    previewDue: "due {{when}}",
    previewEndsNever: "runs until you stop it",
    previewEndsUntil: "until {{date}}",
    footNote: "You can edit the rule later from any card.",
    create: "Create recurring task",
    creating: "Creating…",
    createFailed: "Could not create the recurring task.",
    rolledBack: "The card was rolled back — nothing was left on the board.",
    createdButFailed: "The task exists on the board but its repeat rule could not be saved: {{message}}",

    /* spec §5 NEW — group headers */
    groupCard: "The card",
    groupSchedule: "Schedule",
    groupAlerts: "Reminders & deadline",

    /* spec §5 NEW — destination lane (replaces the retired pill) */
    laneLabel: "Lands in",
    laneHint: "Where each card appears the moment it is created.",
    laneAria: "Destination lane",
    laneOnlyOne: "This board has one lane, so there is nothing to choose yet.",
    laneNone: "This board has no lanes to land in. Add a lane first.",
    createNoLane: "Add a lane to this board first.",

    /* spec §5 NEW — timing block */
    timeLabel: "Time of day",
    startLabel: "Starts on",
    timeAria: "Time of day each card is created",
    startAria: "Date the series starts",
    timeHint: "Cards are created at this instant — reminders and deadlines are measured from it.",
    timeInvalid: "Set a time of day, for example 09:00.",
    startInvalid: "Set the date the series starts.",

    /* spec §5 NEW — offset control */
    remindPreset1d: "1 day before",
    remindPreset1w: "1 week before",
    remindOffsetAria: "Reminder offset",
    deadlineOffsetAria: "Deadline offset",
    offsetValueAria: "Amount",
    offsetUnitAria: "Unit",
    offsetDirectionAria: "Direction",
    offsetBefore: "before",
    offsetAfter: "after",
    unitMinute: "minute",
    unitMinutes: "minutes",
    unitHour: "hour",
    unitHours: "hours",
    offsetInvalid: "Use a whole number from 0 to 999.",
    warnRemindAfterDue: "Reminder falls after the deadline.",

    /* spec §5 NEW — ends / a11y labels / preview */
    untilAria: "Last date the series runs",
    endsHint: "Past this date, no new cards are created.",
    untilBeforeStart: "The end date cannot be before the start date.",
    intervalAria: "Repeat interval",
    ordinalAria: "Which weekday of the month",
    weekdayAria: "Weekday",
    previewRemind: "reminded {{when}}",
  },
};

/* --------------------------------------------------------------------------
   Lookup / merge helpers (no dependencies, no ICU)
   ------------------------------------------------------------------------ */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep-merge a (partial) catalogue over the English base. */
export function mergeMessages(base: unknown, over: unknown): unknown {
  if (!isPlainObject(over)) return over === undefined ? base : over;
  if (!isPlainObject(base)) return over;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined || value === null) continue;
    out[key] = isPlainObject(value) ? mergeMessages(out[key], value) : value;
  }
  return out;
}

function lookup(source: unknown, path: readonly string[]): string | undefined {
  let node: unknown = source;
  for (const part of path) {
    if (!isPlainObject(node)) return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

const INTERPOLATION = /\{\{\s*([\w.]+)\s*\}\}/g;

function interpolate(template: string, params?: TParams): string {
  if (!params) return template;
  return template.replace(INTERPOLATION, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
}

/** Translate a catalogue directly (used for tests/scripts and by `t`). */
export function translate(
  catalogue: unknown,
  key: string,
  params?: TParams
): string {
  const path = key.split(".");
  // Locale first, then English, then the raw key so a gap is visible in QA.
  const raw = lookup(catalogue, path) ?? lookup(EN, path);
  if (typeof raw !== "string") return key;
  return interpolate(raw, params);
}

/* --------------------------------------------------------------------------
   Initial locale resolution: localStorage -> navigator.languages -> en
   ------------------------------------------------------------------------ */

/* Region/language hints that do not resolve by plain prefix matching. Chinese
   is the important one: the script subtag decides, not the region alone, but
   TW/HK/MO users overwhelmingly want Traditional. */
const LOCALE_HINTS: Record<string, Locale> = {
  zh: "zh-Hans",
  "zh-cn": "zh-Hans",
  "zh-sg": "zh-Hans",
  "zh-my": "zh-Hans",
  "zh-hans": "zh-Hans",
  "zh-tw": "zh-Hant",
  "zh-hk": "zh-Hant",
  "zh-mo": "zh-Hant",
  "zh-hant": "zh-Hant",
  "pt-br": "pt",
  "pt-pt": "pt",
  "pt-ao": "pt",
  "pt-mz": "pt",
  ms: "id",
  in: "id",
  no: "en",
  nb: "en",
};

/**
 * Map an arbitrary BCP-47-ish tag to the closest supported locale.
 * zh-TW/zh-HK -> zh-Hant, zh/zh-CN -> zh-Hans, pt-BR/pt-PT -> pt, ms -> id,
 * fr-CA -> fr, and so on. Returns null when nothing sensible matches.
 */
export function normalizeLocale(input: string | null | undefined): Locale | null {
  if (!input) return null;
  const tag = String(input).trim().toLowerCase().replace(/_/g, "-");
  if (!tag) return null;

  const exact = LOCALES.find((l) => l.toLowerCase() === tag);
  if (exact) return exact;

  const hinted = LOCALE_HINTS[tag];
  if (hinted) return hinted;

  const base = tag.split("-")[0];
  if (!base) return null;

  // Script subtag inside the tag wins for Chinese (zh-Hant-*) before the
  // region hint above would have fired.
  if (base === "zh") {
    return /-(hant|tw|hk|mo)\b/.test(tag) ? "zh-Hant" : "zh-Hans";
  }

  const baseHinted = LOCALE_HINTS[base];
  if (baseHinted) return baseHinted;

  return LOCALES.find((l) => l.toLowerCase() === base) ?? null;
}

function readCachedLocale(): Locale | null {
  if (typeof window === "undefined") return null;
  try {
    return normalizeLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    /* private mode / storage disabled */
    return null;
  }
}

function cacheLocale(locale: Locale): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    /* private mode / storage disabled */
  }
}

function detectFromNavigator(): Locale | null {
  if (typeof navigator === "undefined") return null;
  const languages: readonly string[] =
    navigator.languages && navigator.languages.length > 0
      ? navigator.languages
      : navigator.language
        ? [navigator.language]
        : [];
  for (const tag of languages) {
    const hit = normalizeLocale(tag);
    if (hit) return hit;
  }
  return null;
}

/** Cached account preference first, then the browser, then English. */
export function resolveInitialLocale(): Locale {
  return readCachedLocale() ?? detectFromNavigator() ?? DEFAULT_LOCALE;
}

/** Paint <html lang/dir> before React mounts so the first frame is correct. */
export function applyLocaleToDocument(locale: Locale): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.lang = locale;
  root.dir = dirOf(locale);
  root.dataset.locale = locale;
}

/** Called once from main.tsx before createRoot().render(). */
export function initLocaleDocument(): Locale {
  const locale = resolveInitialLocale();
  applyLocaleToDocument(locale);
  return locale;
}

/* --------------------------------------------------------------------------
   React context
   ------------------------------------------------------------------------ */

export type I18nValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string, params?: TParams) => string;
  dir: Direction;
};

function catalogueFor(locale: Locale): unknown {
  if (locale === "en") return EN;
  const over = CATALOGUES[locale];
  return over ? mergeMessages(EN, over) : EN;
}

const FALLBACK_VALUE: I18nValue = {
  locale: DEFAULT_LOCALE,
  setLocale: () => {
    /* no provider mounted: a preview/screenshot harness — no-op */
  },
  t: (key, params) => translate(EN, key, params),
  dir: "ltr",
};

const I18nContext = createContext<I18nValue>(FALLBACK_VALUE);

export function I18nProvider({
  children,
  serverLocale = null,
}: {
  children: ReactNode;
  /**
   * The account preference once /me resolves (users.locale). When it differs
   * from the cached locale we adopt it — the server is the source of truth —
   * without echoing a PATCH straight back.
   */
  serverLocale?: string | null;
}) {
  const [locale, setLocaleState] = useState<Locale>(() => resolveInitialLocale());
  const localeRef = useRef<Locale>(locale);
  const adoptedRef = useRef<string | null>(null);

  // Keep <html lang/dir> in step with React state (setLocale also does this
  // synchronously for the same-frame case).
  useEffect(() => {
    localeRef.current = locale;
    applyLocaleToDocument(locale);
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    if (!isLocale(next) || next === localeRef.current) return;
    localeRef.current = next;
    setLocaleState(next);
    cacheLocale(next);
    applyLocaleToDocument(next);
    // Fire and forget: the account preference is best-effort. Offline, logged
    // out or a 4xx must never block the UI from switching.
    void api("/api/user/profile", {
      method: "PATCH",
      body: JSON.stringify({ locale: next }),
    }).catch(() => {
      /* keep the local choice; it re-syncs on the next successful save */
    });
  }, []);

  // Adopt the account preference when it first resolves (or changes on the
  // server). Local picks made in this session already mirrored to the server,
  // so a stale /me payload is not allowed to bounce the UI back.
  useEffect(() => {
    if (!serverLocale) return;
    if (adoptedRef.current === serverLocale) return;
    adoptedRef.current = serverLocale;
    const tag = normalizeLocale(serverLocale);
    if (!tag || tag === localeRef.current) return;
    localeRef.current = tag;
    setLocaleState(tag);
    cacheLocale(tag);
  }, [serverLocale]);

  const messages = useMemo(() => catalogueFor(locale), [locale]);

  const t = useCallback(
    (key: string, params?: TParams) => translate(messages, key, params),
    [messages]
  );

  const value = useMemo<I18nValue>(
    () => ({ locale, setLocale, t, dir: dirOf(locale) }),
    [locale, setLocale, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  return useContext(I18nContext);
}

/* --------------------------------------------------------------------------
   Picker metadata — each language in its own script, English as a hint
   ------------------------------------------------------------------------ */

export type LocaleLabel = { tag: Locale; native: string; english: string };

export { LOCALE_LABELS } from "./locales";
