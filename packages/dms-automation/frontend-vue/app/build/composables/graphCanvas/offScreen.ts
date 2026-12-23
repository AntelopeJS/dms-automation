import { onBeforeUnmount, type Ref } from "vue";
import type { FlowController } from "./types";

const PORT_OVERHANG_AT_MAX_ZOOM = "64px";
const SETTLE_MS = 300;

/**
 * Marks the nodes off screen with `data-off-screen`, which the stylesheet lets
 * the browser leave undrawn. Only those are marked, as a node the browser may
 * skip cuts its ports, which stick out of it, from the pointer. A node loses
 * its mark as it comes in and takes it once the view has settled. A node is
 * watched once it is measured: one that is skipped before has no size of its
 * own.
 */
export function useOffScreenNodes(flowRef: Ref<FlowController | null>) {
  const gone = new Set<Element>();
  let settling: ReturnType<typeof setTimeout> | undefined;
  let observer: IntersectionObserver | undefined;

  function markGone() {
    for (const node of gone) node.toggleAttribute("data-off-screen", true);
    gone.clear();
  }

  function onCrossing(entries: IntersectionObserverEntry[]) {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        gone.delete(target);
        target.removeAttribute("data-off-screen");
      } else {
        gone.add(target);
      }
    }
    clearTimeout(settling);
    settling = setTimeout(markGone, SETTLE_MS);
  }

  function watchNodes() {
    const root = flowRef.value?.vueFlowRef;
    if (!root) return;
    observer ??= new IntersectionObserver(onCrossing, {
      root,
      rootMargin: PORT_OVERHANG_AT_MAX_ZOOM,
    });
    for (const node of root.querySelectorAll(".vue-flow__node"))
      observer.observe(node);
  }

  onBeforeUnmount(() => {
    observer?.disconnect();
    clearTimeout(settling);
  });

  return { watchNodes };
}
