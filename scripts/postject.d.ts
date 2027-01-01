// postject ships no declarations; this declares the one function its dist/api.js exports, in the shape its README
// and source give. At run time the import is the package itself.
declare module "postject" {
  /** Inject `resourceData` into the executable at `filename` under `resourceName`, flipping the sentinel fuse the options name. */
  export function inject(
    filename: string,
    resourceName: string,
    resourceData: Uint8Array,
    options?: { machoSegmentName?: string; overwrite?: boolean; sentinelFuse?: string },
  ): Promise<void>;
}
