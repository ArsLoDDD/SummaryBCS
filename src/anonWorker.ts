import { anonymize } from "./anonEngine";
import type { Rule, SourceFile } from "./anonTypes";

self.onmessage = ({ data }: MessageEvent<{ files: SourceFile[]; rules: Rule[] }>) => {
  try {
    const result = anonymize(data.files, data.rules, (done) => self.postMessage({ done }));
    self.postMessage({ result });
  } catch {
    self.postMessage({ failed: true });
  }
};
