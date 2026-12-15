const model = document.querySelector(".model");
const still = model.querySelector("img");
const controls = document.querySelector(".controls");
const [left, right] = controls.querySelectorAll("button");

const columns = 6;
const rows = 4;
const frames = columns * rows;
let frame = 0;

function turn(next) {
  frame = ((next % frames) + frames) % frames;
  const x = (frame % columns) / columns;
  const y = Math.floor(frame / columns) / rows;
  still.style.transform = `translate(${-100 * x}%, ${-100 * y}%)`;
}

function enable() {
  still.className = "reel";
  still.src = "/img/spin.webp";
  controls.hidden = false;
  left.onclick = () => turn(frame - 1);
  right.onclick = () => turn(frame + 1);

  still.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const start = frame;
    const distance = model.clientWidth / frames;
    still.setPointerCapture(event.pointerId);
    still.onpointermove = (move) => {
      if (move.pointerId === event.pointerId) {
        turn(start + Math.round((move.clientX - event.clientX) / distance));
      }
    };
  };
  still.onlostpointercapture = () => {
    still.onpointermove = null;
  };
}

// Keep the still if the visitor never reaches the model or the larger image fails.
const observer = new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  const reel = new Image();
  reel.onload = enable;
  reel.src = "/img/spin.webp";
});
observer.observe(model);
