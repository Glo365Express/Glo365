
import { authenticate } from "../middleware/auth.js";
import { requireAffiliate } from "../middleware/permissions.js";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });

function getLimit(value) {
  const n = Number.parseInt(value || "20", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : 20;
}

export async function handleAffiliateRoutes(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (!path.startsWith("/api/affiliate")) return null;

  if (method !== "GET") {
    return json({
      success: false,
      message: "Only GET requests are allowed."
    }, 405);
  }

  const auth = await authenticate(request, env);

  if (!auth?.user) {
    return json({
      success: false,
      message: "Authentication required."
    }, 401);
  }

  const denied = requireAffiliate(auth);

  if (denied) {
    return json({
      success: false,
      message: denied.message
    }, denied.status || 403);
  }

  const affiliateId = auth.user.id;

  try {
    // GET /api/affiliate/dashboard
    if (path === "/api/affiliate/dashboard") {
      const [
        referralCount,
        commissionSummary,
        lossSummary,
        affiliate
      ] = await Promise.all([
        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM users
          WHERE referred_by = ?
        `).bind(affiliateId).first(),

        env.DB.prepare(`
          SELECT
            COUNT(*) AS total_records,
            COALESCE(SUM(amount), 0) AS total_amount,
            COALESCE(SUM(
              CASE WHEN status = 'pending' THEN amount ELSE 0 END
            ), 0) AS pending_amount
          FROM affiliate_commissions
          WHERE affiliate_id = ?
        `).bind(affiliateId).first(),

        env.DB.prepare(`
          SELECT
            COUNT(*) AS total_records,
            COALESCE(SUM(loss_points), 0) AS total_loss_points,
            COALESCE(SUM(commission_amount), 0) AS total_commission
          FROM affiliate_loss_commissions
          WHERE affiliate_id = ?
        `).bind(affiliateId).first(),

        env.DB.prepare(`
          SELECT referral_code, commission_rate, created_at
          FROM users
          WHERE id = ?
        `).bind(affiliateId).first()
      ]);

      return json({
        success: true,
        dashboard: {
          referralCode: affiliate?.referral_code || null,
          commissionRate: affiliate?.commission_rate || 0,
          totalReferrals: referralCount?.total || 0,
          commissions: {
            records: commissionSummary?.total_records || 0,
            totalAmount: commissionSummary?.total_amount || 0,
            pendingAmount: commissionSummary?.pending_amount || 0
          },
          lossCommissions: {
            records: lossSummary?.total_records || 0,
            totalLossPoints: lossSummary?.total_loss_points || 0,
            totalCommission: lossSummary?.total_commission || 0
          }
        }
      });
    }

    // GET /api/affiliate/referrals
    if (path === "/api/affiliate/referrals") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const [result, count] = await Promise.all([
        env.DB.prepare(`
          SELECT
            id,
            username,
            status,
            created_at
          FROM users
          WHERE referred_by = ?
          ORDER BY id DESC
          LIMIT ? OFFSET ?
        `).bind(affiliateId, limit, offset).all(),

        env.DB.prepare(`
          SELECT COUNT(*) AS total
          FROM users
          WHERE referred_by = ?
        `).bind(affiliateId).first()
      ]);

      return json({
        success: true,
        referrals: result.results || [],
        pagination: {
          total: count?.total || 0,
          limit,
          offset
        }
      });
    }

    // GET /api/affiliate/commissions
    if (path === "/api/affiliate/commissions") {
      const limit = getLimit(url.searchParams.get("limit"));
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );

      const [regular, loss] = await Promise.all([
        env.DB.prepare(`
          SELECT
            id,
            referred_user_id,
            amount,
            description,
            status,
            created_at,
            'regular' AS commission_type
          FROM affiliate_commissions
          WHERE affiliate_id = ?
          ORDER BY id DESC
          LIMIT ? OFFSET ?
        `).bind(affiliateId, limit, offset).all(),

        env.DB.prepare(`
          SELECT
            id,
            referred_user_id,
            loss_points AS amount,
            commission_rate,
            commission_amount,
            source_table,
            source_bet_id,
            created_at,
            'loss' AS commission_type
          FROM affiliate_loss_commissions
          WHERE affiliate_id = ?
          ORDER BY id DESC
          LIMIT ? OFFSET ?
        `).bind(affiliateId, limit, offset).all()
      ]);

      const commissions = [
        ...(regular.results || []),
        ...(loss.results || [])
      ].sort((a, b) => {
        return new Date(b.created_at).getTime() -
          new Date(a.created_at).getTime();
      }).slice(0, limit);

      return json({
        success: true,
        commissions,
        pagination: {
          limit,
          offset
        }
      });
    }

    return json({
      success: false,
      message: "Affiliate route not found."
    }, 404);

  } catch {
    return json({
      success: false,
      message: "Unable to load Affiliate information."
    }, 500);
  }
}
