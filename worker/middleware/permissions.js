
/**
 * GLO 365
 * Role & Permission Middleware
 * Cloudflare Workers + D1
 */

import {
  requireAuth,
  requireAdmin,
  requirePrimaryAdmin,
  requireRole
} from "./auth.js";

export const ROLES = Object.freeze({
  USER: "user",
  ADMIN: "admin",
  MODERATOR: "moderator",
  SUBADMIN: "subadmin",
  AFFILIATE: "affiliate"
});

export const USER_STATUSES = Object.freeze({
  ACTIVE: "active",
  SUSPENDED: "suspended",
  BLOCKED: "blocked"
});

export const MODERATOR_PERMISSIONS = Object.freeze([
  "manage_reports",
  "manage_comments",
  "manage_posts",
  "view_users",
  "manage_support"
]);

/**
 * Check whether a role is valid.
 */
export function isValidRole(role) {
  return Object.values(ROLES).includes(role);
}

/**
 * Check whether a status is valid.
 */
export function isValidUserStatus(status) {
  return Object.values(USER_STATUSES).includes(status);
}

/**
 * Check whether a user is the Primary Admin.
 */
export function isPrimaryAdmin(user) {
  return Boolean(
    user &&
    user.role === ROLES.ADMIN &&
    String(user.username || "").toLowerCase() === "adminglo365"
  );
}

/**
 * Prevent modifying the Primary Admin account.
 */
export function protectPrimaryAdmin(targetUser) {
  if (isPrimaryAdmin(targetUser)) {
    return {
      success: false,
      message: "Primary Admin account is protected.",
      status: 403
    };
  }

  return null;
}

/**
 * Require normal authenticated user.
 */
export function requireUser(auth) {
  return requireAuth(auth);
}

/**
 * Require Admin role.
 */
export function requireAdminPermission(auth) {
  return requireAdmin(auth);
}

/**
 * Require Primary Admin role.
 */
export function requirePrimaryAdminPermission(auth) {
  return requirePrimaryAdmin(auth);
}

/**
 * Require Moderator role.
 */
export function requireModerator(auth) {
  return requireRole(auth, [ROLES.MODERATOR]);
}

/**
 * Require Affiliate role.
 */
export function requireAffiliate(auth) {
  return requireRole(auth, [ROLES.AFFILIATE]);
}

/**
 * Require Sub-Admin role.
 */
export function requireSubAdmin(auth) {
  return requireRole(auth, [ROLES.SUBADMIN]);
}

/**
 * Require any one of the supplied roles.
 */
export function requireAnyRole(auth, roles = []) {
  if (!Array.isArray(roles) || roles.length === 0) {
    return {
      success: false,
      message: "No permitted roles configured.",
      status: 403
    };
  }

  return requireRole(auth, roles);
}

/**
 * Load Moderator permissions from D1.
 */
export async function getModeratorPermissions(userId, env) {
  const id = Number(userId);

  if (!Number.isSafeInteger(id) || id <= 0) {
    return [];
  }

  const row = await env.DB.prepare(`
    SELECT permissions
    FROM moderator_permissions
    WHERE user_id = ?
    LIMIT 1
  `).bind(id).first();

  if (!row?.permissions) {
    return [];
  }

  try {
    const permissions = JSON.parse(row.permissions);

    if (!Array.isArray(permissions)) {
      return [];
    }

    return permissions.filter(permission =>
      MODERATOR_PERMISSIONS.includes(permission)
    );
  } catch {
    return [];
  }
}

/**
 * Check a specific Moderator permission.
 */
export async function hasModeratorPermission(
  userId,
  permission,
  env
) {
  if (!MODERATOR_PERMISSIONS.includes(permission)) {
    return false;
  }

  const permissions = await getModeratorPermissions(
    userId,
    env
  );

  return permissions.includes(permission);
}

/**
 * Require a specific Moderator permission.
 */
export async function requireModeratorPermission(
  auth,
  permission,
  env
) {
  const denied = requireModerator(auth);

  if (denied) {
    return denied;
  }

  const allowed = await hasModeratorPermission(
    auth.user.id,
    permission,
    env
  );

  if (!allowed) {
    return {
      success: false,
      message: "Moderator permission denied.",
      status: 403
    };
  }

  return null;
}

/**
 * Check whether one user can manage another user.
 *
 * Admin cannot manage Primary Admin.
 * Users cannot manage themselves through this helper.
 */
export function canManageUser(actor, target) {
  if (!actor || !target) {
    return false;
  }

  if (Number(actor.id) === Number(target.id)) {
    return false;
  }

  if (isPrimaryAdmin(target)) {
    return false;
  }

  if (actor.role === ROLES.ADMIN) {
    return true;
  }

  return false;
}

/**
 * Validate requested role change.
 *
 * Only Admin can assign user, moderator or affiliate.
 * Sub-Admin and Admin roles cannot be assigned here.
 */
export function validateRoleChange(actor, target, newRole) {
  if (!actor || actor.role !== ROLES.ADMIN) {
    return {
      success: false,
      message: "Admin permission required.",
      status: 403
    };
  }

  const protectedAccount = protectPrimaryAdmin(target);

  if (protectedAccount) {
    return protectedAccount;
  }

  if (Number(actor.id) === Number(target?.id)) {
    return {
      success: false,
      message: "You cannot change your own role.",
      status: 403
    };
  }

  const allowedRoles = [
    ROLES.USER,
    ROLES.MODERATOR,
    ROLES.AFFILIATE
  ];

  if (!allowedRoles.includes(newRole)) {
    return {
      success: false,
      message: "Invalid role assignment.",
      status: 400
    };
  }

  return null;
}

/**
 * Validate requested account status change.
 */
export function validateStatusChange(actor, target, newStatus) {
  if (!actor || actor.role !== ROLES.ADMIN) {
    return {
      success: false,
      message: "Admin permission required.",
      status: 403
    };
  }

  const protectedAccount = protectPrimaryAdmin(target);

  if (protectedAccount) {
    return protectedAccount;
  }

  if (Number(actor.id) === Number(target?.id)) {
    return {
      success: false,
      message: "You cannot change your own account status.",
      status: 403
    };
  }

  if (![USER_STATUSES.ACTIVE, USER_STATUSES.SUSPENDED].includes(newStatus)) {
    return {
      success: false,
      message: "Invalid account status.",
      status: 400
    };
  }

  return null;
}
