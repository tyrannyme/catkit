import { createContext, useContext } from "react";

/** Opens a pack model in the Model view. Null where no studio is around, e.g. a harness. */
export const OpenModelContext = createContext<((modelId: string) => void) | null>(null);

export const useOpenModel = () => useContext(OpenModelContext);
