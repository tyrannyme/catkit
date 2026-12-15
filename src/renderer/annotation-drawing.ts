import {
  annotationBox,
  annotationColors,
  type AnnotationColor,
  type AnnotationMark,
} from "@shared/annotations.ts";

/** Sizes follow the frame's shorter side, so a downscaled export looks like the editor. */
export function annotationSizes(width: number, height: number) {
  const side = Math.min(width, height);
  return { stroke: Math.max(2, side * 0.005), font: Math.max(12, side * 0.035) };
}

export const annotationFont = (size: number) =>
  `600 ${size}px Geist, ui-sans-serif, system-ui, sans-serif`;

export function drawAnnotations(
  context: CanvasRenderingContext2D,
  marks: AnnotationMark[],
  width: number,
  height: number,
): void {
  const { stroke, font } = annotationSizes(width, height);
  for (const mark of marks) {
    const color = annotationColors[mark.color];
    const [x0, y0] = [mark.from[0] * width, mark.from[1] * height];
    const [x1, y1] = [mark.to[0] * width, mark.to[1] * height];
    context.save();
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = stroke;
    context.lineCap = "round";
    context.lineJoin = "round";
    // A soft dark edge keeps light colours readable on bright scenes.
    context.shadowColor = "rgba(0, 0, 0, 0.5)";
    context.shadowBlur = stroke * 1.5;
    context.beginPath();
    if (mark.tool === "rect") {
      context.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      context.stroke();
    } else if (mark.tool === "ellipse") {
      context.ellipse(
        (x0 + x1) / 2,
        (y0 + y1) / 2,
        Math.abs(x1 - x0) / 2,
        Math.abs(y1 - y0) / 2,
        0,
        0,
        Math.PI * 2,
      );
      context.stroke();
    } else if (mark.tool === "arrow") {
      const angle = Math.atan2(y1 - y0, x1 - x0);
      const head = Math.min(stroke * 5, Math.hypot(x1 - x0, y1 - y0));
      context.moveTo(x0, y0);
      context.lineTo(x1 - Math.cos(angle) * head * 0.8, y1 - Math.sin(angle) * head * 0.8);
      context.stroke();
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x1 - Math.cos(angle - 0.45) * head, y1 - Math.sin(angle - 0.45) * head);
      context.lineTo(x1 - Math.cos(angle + 0.45) * head, y1 - Math.sin(angle + 0.45) * head);
      context.closePath();
      context.fill();
    } else if (mark.text) {
      context.font = annotationFont(font);
      context.textBaseline = "middle";
      context.shadowColor = "transparent";
      context.strokeStyle = "rgba(0, 0, 0, 0.8)";
      context.lineWidth = font * 0.14;
      context.strokeText(mark.text, x0, y0);
      context.fillText(mark.text, x0, y0);
    }
    context.restore();
    if (mark.tool !== "text" && mark.text) drawMessage(context, mark, width, height, font * 0.6);
  }
}

/** Text on a message tag of each colour. */
const tagInk: Record<AnnotationColor, string> = {
  red: "#ffffff",
  yellow: "#000000",
  blue: "#ffffff",
  white: "#000000",
};

/**
 * A shape's message as a tag in its colour, below a box or circle (above when
 * there's no room) and on the far side of an arrow's tail from its tip.
 */
function drawMessage(
  context: CanvasRenderingContext2D,
  mark: AnnotationMark,
  width: number,
  height: number,
  font: number,
): void {
  context.save();
  context.font = annotationFont(font);
  context.textBaseline = "top";
  const lines = wrapText(context, mark.text!, width * 0.3);
  const lineHeight = font * 1.3;
  const padding = font * 0.45;
  const tagWidth = Math.max(...lines.map((line) => context.measureText(line).width)) + padding * 2;
  const tagHeight = lines.length * lineHeight + padding * 1.4;
  const gap = font * 0.4;
  const arrow = mark.tool === "arrow";
  const [boxLeft, boxTop, , boxBottom] = arrow
    ? [...mark.from, 0, mark.from[1]]
    : annotationBox(mark);
  const [left, top, bottom] = [boxLeft * width, boxTop * height, boxBottom * height];
  const below = arrow ? mark.to[1] <= mark.from[1] : bottom + gap + tagHeight <= height;
  const x = Math.min(Math.max(gap, arrow ? left - tagWidth / 2 : left), width - tagWidth - gap);
  const y = Math.min(
    Math.max(gap, below ? bottom + gap : top - gap - tagHeight),
    height - tagHeight - gap,
  );
  context.fillStyle = annotationColors[mark.color];
  context.shadowColor = "rgba(0, 0, 0, 0.35)";
  context.shadowBlur = font * 0.4;
  context.beginPath();
  context.roundRect(x, y, tagWidth, tagHeight, font * 0.3);
  context.fill();
  context.shadowColor = "transparent";
  context.fillStyle = tagInk[mark.color];
  lines.forEach((line, index) => {
    context.fillText(line, x + padding, y + padding * 0.7 + (index + 0.1) * lineHeight);
  });
  context.restore();
}

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && context.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  return line ? [...lines, line] : lines;
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not read the annotated view."));
    image.src = source;
  });
}

/** Flattens the marks onto the frozen view as a PNG, at most `maxSize` pixels on its long side. */
export async function renderAnnotatedImage(
  base64: string,
  marks: AnnotationMark[],
  maxSize = 1600,
): Promise<string> {
  const image = await loadImage(`data:image/png;base64,${base64}`);
  const scale = Math.min(1, maxSize / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not draw the annotated view.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  drawAnnotations(context, marks, canvas.width, canvas.height);
  return canvas.toDataURL("image/png").split(",")[1] ?? "";
}
