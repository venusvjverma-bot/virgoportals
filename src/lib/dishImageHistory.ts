export interface DishImageGenerationRow {
  id: string;
  targetType: 'dish' | 'combo';
  targetName: string;
  status: 'pending' | 'succeeded' | 'failed';
  generationId: string | null;
  creditDeducted: number;
  refunded: boolean;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

type DishImageGenerationRowData = {
  id: string;
  // Narrowed to the values the database CHECK constraints allow.
  target_type: 'dish' | 'combo';
  target_name: string;
  status: 'pending' | 'succeeded' | 'failed';
  generation_id: string | null;
  credit_deducted: string | number;
  refunded: boolean;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
};

export type { DishImageGenerationRowData };
