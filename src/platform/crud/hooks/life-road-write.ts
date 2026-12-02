import { CrudError } from '../crud-error.js';
import {
  assertLifeBetYearRules,
  LifeRoadError,
  normalizeLifeBetWrite,
  normalizeLifeDirectionWrite,
} from '../../../domains/life-road/validate.js';
import {
  assertLifeRoadNodeSlotUnique,
  LifeRoadNodesError,
  normalizeLifeRoadNodeWrite,
} from '../../../domains/life-road/nodes-validate.js';
import type { AllowedTable } from '../../../config/tables.js';

function throwLifeRoadAsCrud(err: unknown): never {
  if (err instanceof LifeRoadError) {
    throw new CrudError(err.message, err.status);
  }
  if (err instanceof LifeRoadNodesError) {
    throw new CrudError(err.message, err.status);
  }
  throw err;
}

/** normalizeWriteData 内：life_* 表字段归一化 */
export function normalizeLifeRoadPayload(
  table: AllowedTable,
  result: Record<string, unknown>,
  isCreate: boolean,
): void {
  if (table === 'life_directions') {
    try {
      normalizeLifeDirectionWrite(result, isCreate);
    } catch (err) {
      throwLifeRoadAsCrud(err);
    }
  }

  if (table === 'life_bets') {
    try {
      normalizeLifeBetWrite(result, isCreate);
    } catch (err) {
      throwLifeRoadAsCrud(err);
    }
  }

  if (table === 'life_road_nodes') {
    try {
      normalizeLifeRoadNodeWrite(result, isCreate);
    } catch (err) {
      throwLifeRoadAsCrud(err);
    }
  }
}

/** create/update 写前：life_bets / life_road_nodes 规则校验 */
export async function assertLifeRoadWriteRules(
  table: AllowedTable,
  payload: Record<string, unknown>,
  opts: { isCreate: boolean; excludeId?: string },
): Promise<void> {
  if (table === 'life_bets') {
    try {
      await assertLifeBetYearRules(payload, {
        isCreate: opts.isCreate,
        excludeId: opts.excludeId,
      });
    } catch (err) {
      throwLifeRoadAsCrud(err);
    }
  }

  if (table === 'life_road_nodes') {
    try {
      await assertLifeRoadNodeSlotUnique(payload, {
        isCreate: opts.isCreate,
        excludeId: opts.excludeId,
      });
    } catch (err) {
      throwLifeRoadAsCrud(err);
    }
  }
}
