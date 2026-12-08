import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ActivityIcon, AlarmClockIcon, CircleCheckIcon, InboxIcon, PinIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect } from "react";
import { cn } from "~/lib/utils";
import {
  animateSidebarLayoutChanges,
  sidebarMarkerId,
  type SidebarListMarker,
} from "../Sidebar.logic";
import { SIDEBAR_SORTABLE_DRAG_DISABLED } from "./SidebarThreadRow";

function SortableSidebarMarker(props: {
  marker: SidebarListMarker;
  className?: string;
  children?: ReactNode;
  revealOverflow?: boolean;
  "data-testid"?: string;
  sectionHeading?: string | undefined;
}) {
  const { node, setNodeRef, transform, transition } = useSortable({
    id: sidebarMarkerId(props.marker),
    disabled: SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the projected drop box inside the scroll viewport as drag transforms move it
  useLayoutEffect(() => {
    if (props.revealOverflow && transform?.y !== undefined) {
      node.current?.firstElementChild?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [node, props.revealOverflow, transform?.y]);
  return (
    <li
      ref={setNodeRef}
      data-thread-selection-safe
      data-testid={props["data-testid"]}
      data-sidebar-section-heading={props.sectionHeading}
      className={cn("list-none", props.className)}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: props.marker.endsWith("-placeholder") ? "none" : transition,
        visibility: transform?.scaleY === 0 ? "hidden" : undefined,
      }}
    >
      {props.children}
    </li>
  );
}

export function SidebarSectionPlaceholder(props: {
  marker: "active-placeholder" | "settled-placeholder";
  label: string;
  showHint: boolean;
  isDropTarget: boolean;
}) {
  return (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      className="relative mx-0.5 -mb-px h-0"
      // Revealing on every drag scrolls the list out from under the pointer.
      revealOverflow={
        props.marker === "settled-placeholder" && props.showHint && props.isDropTarget
      }
    >
      {props.showHint ? (
        <div
          className={cn(
            "absolute inset-x-0 top-0 flex h-9 items-center justify-center rounded-md border border-dashed border-sidebar-foreground/25 text-xs text-sidebar-foreground/80",
            props.isDropTarget && "border-primary/40 bg-primary/5 text-primary",
          )}
        >
          {props.label}
        </div>
      ) : null}
    </SortableSidebarMarker>
  );
}

export function SidebarDragBoundary(props: {
  marker: "pinned-header" | "pinned-divider";
  label: string;
  count: number;
  showWhenEmpty?: boolean;
  toggle: SidebarSectionToggleProps["toggle"];
  dragging: boolean;
  isDropTarget: boolean;
}) {
  const section = props.marker === "pinned-header" ? "pinned" : "active";
  const showHeading = (props.count > 0 || props.showWhenEmpty) && !props.dragging;
  return (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      sectionHeading={showHeading ? section : undefined}
      className={cn(
        "relative mx-0.5",
        showHeading && "h-8 shrink-0",
        !showHeading && "pointer-events-none -mb-px",
        !showHeading && (props.dragging ? "h-6" : "h-0"),
      )}
    >
      {showHeading ? (
        <SidebarSectionToggle section={section} {...props} />
      ) : props.dragging ? (
        <div className="sidebar-drag-boundary-label absolute inset-x-2 top-1 flex h-4 items-center gap-2">
          <span
            className={cn(
              "min-w-0 truncate text-xs font-semibold",
              props.isDropTarget ? "text-primary" : "text-sidebar-foreground",
            )}
          >
            {props.label}
          </span>
          <span
            aria-hidden
            className={cn(
              "h-px flex-1",
              props.isDropTarget ? "bg-primary/50" : "bg-sidebar-foreground/25",
            )}
          />
        </div>
      ) : null}
    </SortableSidebarMarker>
  );
}

const shelfIcons = {
  pinned: PinIcon,
  active: InboxIcon,
  working: ActivityIcon,
  snoozed: AlarmClockIcon,
  settled: CircleCheckIcon,
};

export function SidebarSectionHeader(props: {
  marker: "working-header" | "snoozed-header" | "settled-header";
  label: string;
  count: number;
  className?: string;
  dragging?: boolean;
  isDropTarget?: boolean;
  toggle: { expanded: boolean; onToggle: () => void };
}) {
  const shelf =
    props.marker === "working-header"
      ? "working"
      : props.marker === "snoozed-header"
        ? "snoozed"
        : "settled";
  return (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      sectionHeading={shelf}
      className={cn("relative mx-0.5 h-8", props.className)}
    >
      <SidebarSectionToggle
        section={shelf}
        {...props}
        toggle={props.count > 0 ? props.toggle : undefined}
      />
    </SortableSidebarMarker>
  );
}

type SidebarSectionToggleProps = {
  section: keyof typeof shelfIcons;
  label: string;
  count: number;
  dragging?: boolean;
  isDropTarget?: boolean;
  toggle: { expanded: boolean; onToggle: () => void } | undefined;
};

function SidebarSectionToggle(props: SidebarSectionToggleProps) {
  const Icon = shelfIcons[props.section];
  return (
    <CollapsibleSectionHeader
      data-sidebar-row={props.toggle ? `shelf:${props.section}` : undefined}
      onClick={props.toggle?.onToggle}
      expanded={props.toggle?.expanded}
      variant="sidebar"
      tone={props.isDropTarget ? "accent" : props.dragging ? "emphasized" : "muted"}
      data-testid={`sidebar-${props.section}-shelf-toggle`}
      leading={<Icon aria-hidden className="size-3.5 shrink-0" />}
      accessory={<span className="tabular-nums">{props.count}</span>}
    >
      {props.label}
    </CollapsibleSectionHeader>
  );
}
