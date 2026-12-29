import { Suspense } from "react";
import { Workspace } from "@/components/workspace/Workspace";

/** Home: the dashboards and recent reconciliations */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <Workspace />
    </Suspense>
  );
}
