const SPARKS = ["oklch(0.6 0.15 252)", "#6d4ae0", "#e86bb4"];
const ease = "cubic-bezier(0.23, 1, 0.32, 1)";

/**
 * A clicked Send fires its arrow up and throws sparks out of the button's slot.
 * The slot outlives the button, which turns into Stop as the turn starts.
 */
export function launchSend(slot: HTMLElement | null): void {
  if (!slot || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  slot.querySelector(".composer-send svg")?.animate(
    [
      { translate: "0 0", opacity: 1 },
      { translate: "0 -26px", opacity: 0, offset: 0.4 },
      { translate: "0 22px", opacity: 0, offset: 0.41 },
      { translate: "0 0", opacity: 1 },
    ],
    { duration: 640, easing: ease },
  );
  const ring = document.createElement("span");
  ring.className = "composer-send-ring";
  slot.append(ring);
  ring.animate(
    [
      { scale: "1", opacity: 0.7 },
      { scale: "2.1", opacity: 0 },
    ],
    { duration: 560, easing: ease },
  ).onfinish = () => ring.remove();
  // A fan of sparks, mostly upward, since the composer clips below and to the right.
  for (let index = 0; index < 9; index++) {
    const angle = ((-165 + index * (150 / 8) + (Math.random() * 10 - 5)) * Math.PI) / 180;
    const distance = 24 + Math.random() * 14;
    const spark = document.createElement("span");
    spark.className = "composer-send-spark";
    spark.style.background = spark.style.color = SPARKS[index % SPARKS.length]!;
    slot.append(spark);
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance;
    // Sparks fly out bright and fade only over the last stretch.
    spark.animate(
      [
        { translate: "0 0", scale: "1.2", opacity: 1 },
        { translate: `${x * 0.8}px ${y * 0.8}px`, scale: "0.9", opacity: 1, offset: 0.45 },
        { translate: `${x}px ${y}px`, scale: "0.2", opacity: 0 },
      ],
      { duration: 520 + Math.random() * 220, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" },
    ).onfinish = () => spark.remove();
  }
}
