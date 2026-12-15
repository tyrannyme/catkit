import type { ReactElement, SVGProps } from "react";
import { cn } from "@/lib/utils";

/*
 * Spectrum 2 workflow icons (Apache-2.0, adobe/react-spectrum @ a562b33,
 * packages/@react-spectrum/s2/s2wf-icons; licence in assets/spectrum-icons/LICENSE).
 * Each export is named for its use; the Spectrum icon it draws is the string beside it.
 */
const sources = import.meta.glob<string>("./assets/spectrum-icons/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});
const bodies = new Map<string, string>();
for (const [file, svg] of Object.entries(sources))
  bodies.set(
    file.slice(file.lastIndexOf("/") + 1, -".svg".length),
    svg
      .replace(/^[\s\S]*?<svg[^>]*>/, "")
      .replace(/<\/svg>\s*$/, "")
      .replace(/var\(--iconPrimary, #[0-9a-f]+\)/gi, "currentColor"),
  );

export type IconProps = Omit<SVGProps<SVGSVGElement>, "children" | "dangerouslySetInnerHTML"> & {
  size?: number | string;
  /** Ignored: Spectrum icons are filled shapes. */
  strokeWidth?: number | string;
  /** A tooltip, drawn as the SVG's own title. */
  title?: string;
};
export type IconComponent = (props: IconProps) => ReactElement;

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

function spectrum(name: string, filled?: string): IconComponent {
  function Icon({
    size = 20,
    strokeWidth: _strokeWidth,
    fill,
    title,
    className,
    ...rest
  }: IconProps) {
    const shape = filled && fill && fill !== "none" ? filled : name;
    const body = bodies.get(shape) ?? "";
    return (
      <svg
        viewBox="0 0 20 20"
        width={size}
        height={size}
        fill="currentColor"
        focusable="false"
        aria-hidden={rest["aria-label"] ? undefined : true}
        {...rest}
        className={cn("icon", className)}
        dangerouslySetInnerHTML={{
          __html: title ? `<title>${escapeText(title)}</title>${body}` : body,
        }}
      />
    );
  }
  Icon.displayName = name;
  return Icon;
}

/** A spinning arc for work in progress; Spectrum draws progress as a circle, not an icon. */
export function LoaderCircle({
  size = 20,
  strokeWidth: _strokeWidth,
  className,
  ...rest
}: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      focusable="false"
      aria-hidden={rest["aria-label"] ? undefined : true}
      {...rest}
      className={cn("icon", className)}
    >
      <circle
        cx="10"
        cy="10"
        r="7.25"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="1.5"
      />
      <path
        d="M10 2.75a7.25 7.25 0 0 1 7.25 7.25"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Spectrum has no plain minus or square; these follow its 1.5 unit stroke. */
export function Minus({ size = 20, strokeWidth: _strokeWidth, className, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      focusable="false"
      aria-hidden
      {...rest}
      className={cn("icon", className)}
    >
      <path d="M4.25 10h11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
export function Square({
  size = 20,
  strokeWidth: _strokeWidth,
  fill,
  className,
  ...rest
}: IconProps) {
  const solid = !!fill && fill !== "none";
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      focusable="false"
      aria-hidden
      {...rest}
      className={cn("icon", className)}
    >
      <rect
        x="4.75"
        y="4.75"
        width="10.5"
        height="10.5"
        rx="2"
        fill={solid ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export const AlignBottom = spectrum("AlignBottom");
export const AlignCenter = spectrum("AlignCenter");
export const AlignLeft = spectrum("AlignLeft");
export const AlignMiddle = spectrum("AlignMiddle");
export const AlignRight = spectrum("AlignRight");
export const AlignTop = spectrum("AlignTop");
export const Aperture = spectrum("Exposure");
export const Archive = spectrum("Archive");
export const ArrowDownToLine = spectrum("Download");
export const ArrowUp = spectrum("ArrowUpSend");
export const AtSign = spectrum("Mention");
export const BadgeCheck = spectrum("BadgeVerified");
export const BookOpen = spectrum("Tutorials");
export const Bookmark = spectrum("Bookmark");
export const Box = spectrum("3DAsset");
export const Brain = spectrum("AIMark");
export const Camera = spectrum("Camera");
export const ChartNoAxesCombined = spectrum("ChartTrend");
export const Check = spectrum("Checkmark");
export const ChevronDown = spectrum("ChevronDown");
export const ChevronLeft = spectrum("ChevronLeft");
export const ChevronRight = spectrum("ChevronRight");
export const ChevronUp = spectrum("ChevronUp");
export const Circle = spectrum("Circle");
export const CircleAlert = spectrum("AlertDiamond");
export const CircleCheck = spectrum("CheckmarkCircle");
export const CircleDashed = spectrum("ClockPending");
export const CircleDollarSign = spectrum("Wallet");
export const CircleHelp = spectrum("HelpCircle");
export const CircleSlash = spectrum("Cancel");
export const CircleX = spectrum("CloseCircle");
export const Clapperboard = spectrum("MovieCamera");
export const ClipboardCheck = spectrum("CheckmarkCircle");
export const ClipboardCopy = spectrum("Copy");
export const Clock3 = spectrum("Clock");
export const CloudSun = spectrum("Lighten");
export const Code = spectrum("Code");
export const Coins = spectrum("Wallet");
export const Copy = spectrum("Copy");
export const DistributeHorizontally = spectrum("DistributeSpaceHorizontally");
export const DistributeVertically = spectrum("DistributeSpaceVertically");
export const CornerUpRight = spectrum("OpenIn");
export const Cuboid = spectrum("3D");
export const Download = spectrum("Download");
export const Expand = spectrum("Maximize");
export const Eye = spectrum("Visibility");
export const EyeOff = spectrum("VisibilityOff");
export const FastForward = spectrum("StepForward");
export const FileCode = spectrum("Code");
export const Focus = spectrum("Target");
export const Folder = spectrum("Folder");
export const FolderInput = spectrum("Import");
export const FolderOpen = spectrum("FolderOpen");
export const FolderPlus = spectrum("FolderAdd");
export const Gauge = spectrum("SpeedFast");
export const Globe = spectrum("GlobeGrid");
export const GraduationCap = spectrum("Education");
export const Group = spectrum("Group");
export const Ungroup = spectrum("GroupNo");
export const Grid3X3 = spectrum("GridTypeLines");
export const GripVertical = spectrum("GridTypeDots");
export const Hammer = spectrum("Tools");
export const HelpCircle = spectrum("HelpCircle");
export const History = spectrum("History");
export const Image = spectrum("Image");
export const ImageOff = spectrum("MediaOffline");
export const ImagePlus = spectrum("ImageAdd");
export const Images = spectrum("Images");
export const Import = spectrum("Import");
export const Info = spectrum("InfoCircle");
export const Layers = spectrum("Layers");
export const Layers3 = spectrum("Layers");
export const LayoutGrid = spectrum("ViewGrid");
export const Lightbulb = spectrum("Lightbulb");
export const Link = spectrum("Link");
export const ListChecks = spectrum("ListMultiSelect");
export const ListEnd = spectrum("OrderBottom");
export const ListOrdered = spectrum("ListNumbered");
export const ListPlus = spectrum("AddContent");
export const Magnet = spectrum("GridsAndRulers");
export const Maximize2 = spectrum("Maximize");
export const MessageCircleQuestion = spectrum("Feedback");
export const MessageSquareQuote = spectrum("CommentText");
export const MoreHorizontal = spectrum("More");
export const Mountain = spectrum("Background");
export const Move3D = spectrum("Move");
export const MoveUpRight = spectrum("OpenIn");
export const NotebookPen = spectrum("FileText");
export const FileText = spectrum("FileText");
export const Package = spectrum("Project");
export const PackageCheck = spectrum("Publish");
export const PackagePlus = spectrum("ProjectAddInto");
export const Paintbrush = spectrum("Brush");
export const Palette = spectrum("Color");
export const PanelLeftClose = spectrum("ChevronDoubleLeft");
export const PanelLeftOpen = spectrum("ChevronDoubleRight");
export const Pause = spectrum("Pause");
export const Paperclip = spectrum("Attach");
export const PenLine = spectrum("Draw");
export const Pencil = spectrum("Edit");
export const PencilRuler = spectrum("Ruler");
export const Play = spectrum("Play");
export const PlugZap = spectrum("Plugin");
export const Plus = spectrum("Add");
export const Quote = spectrum("CommentText");
export const Redo2 = spectrum("Redo");
export const Repeat = spectrum("Refresh");
export const Repeat2 = spectrum("Revert");
export const Rotate3D = spectrum("RotateCW");
export const RotateCcw = spectrum("RotateCCW");
export const Save = spectrum("SaveFloppy");
export const Scaling = spectrum("Resize");
export const ScanEye = spectrum("Preview");
export const ScanSearch = spectrum("Discover");
export const Search = spectrum("Search");
export const Settings = spectrum("Settings");
export const SlidersHorizontal = spectrum("Properties");
export const Sparkles = spectrum("MagicWand");
export const SquarePen = spectrum("New");
export const Star = spectrum("Star", "StarFilled");
export const StepForward = spectrum("StepForward");
export const StickyNote = spectrum("StickyNote");
export const Sun = spectrum("Lighten");
export const Trash2 = spectrum("Delete");
export const TriangleAlert = spectrum("AlertTriangle");
export const Type = spectrum("Text");
export const Undo2 = spectrum("Undo");
export const Upload = spectrum("Upload");
export const User = spectrum("User");
export const UserRound = spectrum("UserAvatar");
export const UserRoundSearch = spectrum("UserFollowing");
export const Wallet = spectrum("Wallet");
export const Waves = spectrum("AudioWave");
export const Wrench = spectrum("Tools");
export const WandSparkles = spectrum("MagicWand");
export const X = spectrum("Close");
