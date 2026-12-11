export const TRUSTED_MANAGER_KEY = 'plugkit:trusted-manager-id';

export function isTrustedManager(
  sender: { id?: string; url?: string },
  trustedId: unknown,
): boolean {
  return typeof trustedId === 'string' && trustedId.length > 0 &&
    sender.id === trustedId &&
    Boolean(sender.url && /^(chrome|moz)-extension:\/\//.test(sender.url));
}
