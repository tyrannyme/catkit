import * as nodes from "three/tsl";

/** A node in a TSL shader graph. */
export type ShaderNode = any;
/** A uniform node; its `value` is what the shader reads. */
export type Uniform<T> = ShaderNode & { value: T };

/**
 * `three/tsl` with loose types. Its typings reject much of the chained node
 * arithmetic that builds valid shaders, so CatKit's graphs are typed as nodes and
 * checked by compiling them in the running app.
 */
export const tsl = nodes as unknown as { [Name in keyof typeof nodes]: ShaderNode };
