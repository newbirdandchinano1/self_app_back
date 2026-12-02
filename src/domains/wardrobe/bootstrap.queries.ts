/**
 * 衣橱首屏聚合（阶段 2.A）：只调各聚合 queries，零写库。
 */
import { WardrobeError } from './errors.js';
import { formatCloset } from './format.js';
import { getBodyProfile, listOptions } from './closets-options.js';
import { countItems, listCategories, listItems } from './items.js';
import { listOccasions, listOutfits } from './outfits-wear.js';
import { getWearWeek } from './wear.js';
import { getActiveCloset, resolveDefaultClosetId } from './shared-reads.js';

// —— Bootstrap ——

export async function bootstrapWardrobe(closetIdRaw?: unknown) {
  const closetId = await resolveDefaultClosetId(closetIdRaw);
  const closet = await getActiveCloset(closetId);
  if (!closet) throw new WardrobeError('衣橱不存在', 404);

  const [categories, occasions, itemsPage, outfits, wearWeek, itemCount, optionsList, bodyProfile] =
    await Promise.all([
      listCategories(closetId),
      listOccasions(),
      listItems({ closet_id: closetId, status: 'active', limit: 200, offset: 0 }),
      listOutfits({ closet_id: closetId, status: 'active' }),
      getWearWeek(closetId),
      countItems(closetId, 'active'),
      listOptions({ closet_id: closetId }),
      getBodyProfile(closetId),
    ]);

  const recentOutfits = outfits.slice(0, 12);

  return {
    closet: formatCloset(closet),
    categories,
    occasions,
    items: itemsPage.items,
    item_count: itemCount.count,
    outfits: recentOutfits,
    outfit_count: outfits.length,
    wear_week: wearWeek,
    options: optionsList,
    body_profile: bodyProfile,
  };
}
