import { useEffect, useState } from "react";
import { applySwUpdate, subscribeToSwUpdate } from "../pwa";

/**
 * Non-blocking "update ready" badge. Shown per tab; accepting the update only
 * reloads the tab that clicked Reload (see src/pwa.ts).
 */
export function SwUpdateBadge() {
  const [available, setAvailable] = useState(false);
  const [hidden, setHidden] = useState(false);

  useEffect(
    () =>
      subscribeToSwUpdate((worker) => {
        setAvailable(worker !== null);
        setHidden(false);
      }),
    []
  );

  if (!available || hidden) return null;

  return (
    <div className="sw-update" role="status">
      <span>Update ready</span>
      <button type="button" className="btn btn-sm btn-primary" onClick={applySwUpdate}>
        Reload
      </button>
      <button type="button" className="btn btn-sm" onClick={() => setHidden(true)}>
        Later
      </button>
    </div>
  );
}
