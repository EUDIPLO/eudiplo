import { Writable } from "node:stream";

/**
 * A pino transport target that accepts records but never finishes closing,
 * like an OpenTelemetry exporter whose collector does not answer.
 */
export default function neverClosingTarget() {
    return new Writable({
        write(_chunk, _encoding, done) {
            done();
        },
        final() {
            // Never calls back: ending this target never completes.
        },
    });
}
