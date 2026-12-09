import DefaultTexture from '../assets/textures/default.png';
import SimpleTexture from '../assets/textures/simple.png';
import CircleTexture from '../assets/textures/circle.png';

// Each entry is an inlined image URL; renderers load a URL asynchronously when constructed.

/** Solid white 64×64 square, fully opaque to the edges. */
export const Default: string = DefaultTexture;
/** Soft white 256×256 round sprite: alpha falls off smoothly from the center to nearly zero at the edge. */
export const Simple: string = SimpleTexture;
/** Descriptive name for {@link Simple}; the same image URL. */
export const SoftCircle: string = SimpleTexture;
/** Hard-edged white 64×64 disc with an antialiased rim and transparent corners. */
export const Circle: string = CircleTexture;
