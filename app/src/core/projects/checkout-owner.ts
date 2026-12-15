import { isAbsolute } from "node:path";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { checkoutRegistrationPath, isCheckoutId, readCheckoutId, type CheckoutId } from "./checkout-identity.js";
import { canonicalProject, ensureCheckoutStateId, projectRegistrySnapshot } from "./project-registry.js";

export interface CheckoutOwner {
  checkoutId: CheckoutId;
  /** Last known path for diagnostics. Ownership follows the marker. */
  checkout: string;
}

export function captureCheckoutOwner(root: string): CheckoutOwner {
  const checkout = canonicalProject(root);
  const path = checkoutRegistrationPath(checkout);
  if (!path) throw new InvalidInput("This operation requires a Git checkout");
  const checkoutId = ensureCheckoutStateId(checkout);
  if (!isCheckoutId(checkoutId)) throw new InvalidInput("This operation requires a Git checkout identity");
  return { checkoutId, checkout };
}

export function decodeCheckoutOwner(value: Record<string, unknown>): CheckoutOwner {
  const { checkoutId, checkout } = value;
  if (!isCheckoutId(checkoutId) || typeof checkout !== "string" || !isAbsolute(checkout) || /[\0\r\n]/.test(checkout))
    throw new InvalidInput("Invalid operation checkout owner");
  return { checkoutId, checkout };
}

export function ownedByCheckout(owner: CheckoutOwner, checkoutId: CheckoutId | undefined): boolean {
  return owner.checkoutId === checkoutId;
}

export function checkoutOwnerLocation(owner: CheckoutOwner): string {
  return projectRegistrySnapshot().byId.get(owner.checkoutId)?.path ?? owner.checkout;
}

export function requireCheckoutOwner(root: string, owner: CheckoutOwner, operation: string): void {
  if (!ownedByCheckout(owner, readCheckoutId(root)))
    throw new StateConflict(`Recover ${operation} in ${checkoutOwnerLocation(owner)}`);
}
