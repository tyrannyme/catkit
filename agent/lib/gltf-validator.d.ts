declare module "gltf-validator" {
  export interface ValidationMessage {
    code: string;
    severity: 0 | 1 | 2 | 3;
    message: string;
    pointer?: string;
    offset?: number;
  }

  export interface ValidationReport {
    issues: {
      numErrors: number;
      numWarnings: number;
      numInfos: number;
      numHints: number;
      messages: ValidationMessage[];
      truncated: boolean;
    };
  }

  export function validateBytes(
    bytes: Uint8Array,
    options?: {
      format?: "glb" | "gltf";
      maxIssues?: number;
      writeTimestamp?: boolean;
      ignoredIssues?: string[];
    },
  ): Promise<ValidationReport>;
}
