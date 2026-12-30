// The protobuf side of the conversation store: the `.proto` closure recovered from agy 1.6.4, which 1.6.5 and 1.6.6 kept, as one protobufjs root, loaded
// from the JSON descriptor beside this file (built by scripts/build_antigravity_descriptor.ts from the recovered
// sources), and the codec of each message the store keeps. Decoding renders enums by name and 64-bit counts as
// decimal strings, so a decoded record is JSON and loses nothing; encoding takes that same JSON back.

import protobuf from "protobufjs";
import type {
  DecodedStep,
  GeneratorMetadata,
  StepMetadata,
  StepPayload,
  TrajectoryMetadata,
} from "../harness/records.ts";
import descriptor from "./descriptor.json" with { type: "json" };

const CONVERSION: protobuf.IConversionOptions = {
  enums: String,
  longs: String,
  bytes: String,
  defaults: false,
  oneofs: true,
};

let loaded: protobuf.Root | undefined;

/** Both directions of one message type; what decoding yields may be looser than what encoding takes. */
export interface Codec<Decoded extends object, Encoded extends object = Decoded> {
  decode(bytes: Uint8Array): Decoded;
  encode(value: Encoded): Uint8Array;
}

/** The `.proto` closure as one reflection root, loaded once. */
export function protoRoot(): protobuf.Root {
  loaded ??= protobuf.Root.fromJSON(descriptor as protobuf.INamespace);

  return loaded;
}

function codec<Decoded extends object, Encoded extends object = Decoded>(
  typeName: string,
): Codec<Decoded, Encoded> {
  return {
    decode(bytes) {
      const type = protoRoot().lookupType(typeName);
      return type.toObject(type.decode(bytes), CONVERSION) as Decoded;
    },
    encode(value) {
      const type = protoRoot().lookupType(typeName);
      return type.encode(type.fromObject(value)).finish();
    },
  };
}

/** The `gemini_coder.Step` a `steps.step_payload` blob holds. */
export const STEP: Codec<DecodedStep, StepPayload> = codec("gemini_coder.Step");

/** The `exa.cortex_pb.CortexStepMetadata` a `steps.metadata` blob holds, the same message as the payload's. */
export const STEP_METADATA: Codec<StepMetadata> = codec("exa.cortex_pb.CortexStepMetadata");

/** The `exa.cortex_pb.CortexTrajectoryMetadata` the `trajectory_metadata_blob` row holds. */
export const TRAJECTORY_METADATA: Codec<TrajectoryMetadata> = codec(
  "exa.cortex_pb.CortexTrajectoryMetadata",
);

/** The `exa.cortex_pb.CortexStepGeneratorMetadata` a `gen_metadata` row holds. */
export const GENERATOR_METADATA: Codec<GeneratorMetadata> = codec(
  "exa.cortex_pb.CortexStepGeneratorMetadata",
);

/**
 * The number an enum value's name stands for.
 *
 * @throws {Error} the enum has no value of that name
 */
export function enumNumber(enumName: string, name: string): number {
  const { values } = protoRoot().lookupEnum(enumName);
  const value = Object.hasOwn(values, name) ? values[name] : undefined;
  if (value === undefined)
    throw new Error(`${enumName} has no value named ${JSON.stringify(name)}`);

  return value;
}

/** True when the enum has a value of that name: its own, not one of the numbers-to-names map it inherits. */
export function hasEnumValue(enumName: string, name: string): boolean {
  return Object.hasOwn(protoRoot().lookupEnum(enumName).values, name);
}
