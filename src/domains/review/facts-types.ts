/**
 * 复盘事实 DTO：对齐 App `lib/review/review-day-facts.ts` + `review-life-road-facts.ts`。
 */
export type ReviewFactsScope = 'daily' | 'weekly' | 'monthly';

export type ReviewDayFactItem = {
  kind: 'frog' | 'todo' | 'habit';
  id: string;
  title: string;
  done: boolean;
  count?: number;
  /** 周/月：周期内应出现天数 */
  scheduledDays?: number;
  /** 周/月：周期内已完成/已打卡天数 */
  doneDays?: number;
};

export type ReviewDayHealthRecord = {
  id: string;
  title: string;
  calories: number;
  /** 单条水分（ml）；饮水行用于右侧展示 */
  hydration?: number;
  comment: string;
};

export type ReviewDayFinanceTxn = {
  id: string;
  name: string;
  typeLabel: string;
  amount: number;
  category: string;
  note: string;
  ymd?: string;
};

export type ReviewHealthDayPoint = {
  ymd: string;
  hydrationPct: number;
  proteinPct: number;
  carbohydratePct: number;
  caloriesPct: number;
  weightKg: number | null;
  hasIntake: boolean;
  /** 当日摄入绝对量；供周/月图表点选详情 */
  hydration?: number;
  protein?: number;
  carbohydrate?: number;
  calories?: number;
  targetHydration?: number;
  targetProtein?: number;
  targetCarbohydrate?: number;
  targetCalories?: number;
};

export type ReviewTasksDayPoint = {
  ymd: string;
  done: number;
  total: number;
  pct: number;
};

export type ReviewFinanceDayPoint = {
  ymd: string;
  income: number;
  expense: number;
  net: number;
  hasFlow: boolean;
};

export type ReviewLifeRoadProgressGrain = 'day' | 'week';

export type ReviewLifeRoadProgressPoint = {
  key: string;
  label: string;
  added: number;
  cumulative: number;
};

export type ReviewLifeRoadEmptyReason =
  | 'no_month_goal'
  | 'no_projects'
  | 'no_week_tasks'
  | null;

/** 月达标清单条目（对齐 App life-road acceptance_criteria，复盘只读） */
export type ReviewLifeRoadAcceptanceItem = {
  id: string;
  text: string;
  done: boolean;
  priority: 'p0' | 'p1' | 'p2' | 'p3' | 'p4';
  children?: ReviewLifeRoadAcceptanceItem[];
};

export type ReviewLifeRoadFacts = {
  monthTitle: string | null;
  monthStatus: string | null;
  monthStatusLabel: string | null;
  monthLabel: string;
  monthNote: string | null;
  weekRangeLabel: string | null;
  weekDone: number;
  weekTotal: number;
  weekTitles: string[];
  monthDone: number;
  monthTotal: number;
  monthProjectCount: number;
  monthProjectsDone: number;
  monthProgressPercent: number | null;
  emptyReason: ReviewLifeRoadEmptyReason;
  progressSeries: ReviewLifeRoadProgressPoint[];
  progressGrain: ReviewLifeRoadProgressGrain | null;
  /** 本月达标清单（任务树）；无清单时为空数组 */
  acceptanceItems: ReviewLifeRoadAcceptanceItem[];
};

export type ReviewDayFacts = {
  frogs: ReviewDayFactItem[];
  todos: ReviewDayFactItem[];
  habits: ReviewDayFactItem[];
  /** 兼容旧 UI：青蛙 + 待办（标题可含状态前缀） */
  tasks?: ReviewDayFactItem[];
  tasksDailySeries?: ReviewTasksDayPoint[];
  financeDailySeries?: ReviewFinanceDayPoint[];
  health: {
    hydration: number;
    protein: number;
    carbohydrate: number;
    calories: number;
    targetHydration: number;
    targetProtein: number;
    targetCarbohydrate: number;
    targetCalories: number;
    weightKg: number | null;
    records?: ReviewDayHealthRecord[];
    daysWithData?: number;
    periodDays?: number;
    weightFirstKg?: number | null;
    weightLastKg?: number | null;
    dailySeries?: ReviewHealthDayPoint[];
  };
  finance: {
    income: number;
    expense: number;
    net: number;
    txns: ReviewDayFinanceTxn[];
    daysWithData?: number;
    periodDays?: number;
  };
  lifeRoad?: ReviewLifeRoadFacts;
};

export const DEFAULT_HEALTH_TARGETS = {
  hydration: 2500,
  protein: 80,
  carbohydrate: 250,
  calories: 2000,
} as const;

export function emptyReviewLifeRoadFacts(opts?: { monthLabel?: string }): ReviewLifeRoadFacts {
  return {
    monthTitle: null,
    monthStatus: null,
    monthStatusLabel: null,
    monthLabel: opts?.monthLabel ?? '',
    monthNote: null,
    weekRangeLabel: null,
    weekDone: 0,
    weekTotal: 0,
    weekTitles: [],
    monthDone: 0,
    monthTotal: 0,
    monthProjectCount: 0,
    monthProjectsDone: 0,
    monthProgressPercent: null,
    emptyReason: 'no_month_goal',
    progressSeries: [],
    progressGrain: null,
    acceptanceItems: [],
  };
}

export function emptyReviewDayFacts(): ReviewDayFacts {
  return {
    frogs: [],
    todos: [],
    habits: [],
    tasks: [],
    health: {
      hydration: 0,
      protein: 0,
      carbohydrate: 0,
      calories: 0,
      targetHydration: DEFAULT_HEALTH_TARGETS.hydration,
      targetProtein: DEFAULT_HEALTH_TARGETS.protein,
      targetCarbohydrate: DEFAULT_HEALTH_TARGETS.carbohydrate,
      targetCalories: DEFAULT_HEALTH_TARGETS.calories,
      weightKg: null,
      records: [],
    },
    finance: { income: 0, expense: 0, net: 0, txns: [] },
    lifeRoad: emptyReviewLifeRoadFacts(),
  };
}
