export class HealthError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = 'HealthError';
  }
}

export type HealthIntakeRow = {
  id: string;
  hydration: number;
  protein: number;
  sodium: number;
  carbohydrate: number;
  calories: number;
  record_date: string;
  quick_add_key: string | null;
  source_image_uri: string | null;
  intake_display_title: string | null;
  intake_ai_comment: string | null;
  created_at: string;
  updated_at: string;
  sync_status: string;
};

export type HealthDailyTargetRow = {
  id: string;
  day_ymd: string;
  target_hydration: number;
  target_protein: number;
  target_sodium: number;
  target_carbohydrate: number;
  target_calories: number;
  rationale_zh: string | null;
  source: string;
  created_at: string;
  updated_at: string;
  sync_status: string;
};
