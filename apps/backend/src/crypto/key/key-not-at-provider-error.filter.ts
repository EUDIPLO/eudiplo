import {
    type ArgumentsHost,
    Catch,
    ConflictException,
    type ExceptionFilter,
} from "@nestjs/common";
import { AllExceptionsFilter } from "../../all-exceptions.filter.js";
import { KeyNotAtProviderError } from "./kms/external-key-reference.js";

/**
 * For the key chain API: a key chain whose key is held in the database while
 * its provider holds keys outside it answers `409` with the reason, since the
 * key chain or the tenant's providers must change. Elsewhere it stays a
 * server error: where a wallet's request needs a signature, the reason is
 * for the log only.
 */
@Catch(KeyNotAtProviderError)
export class KeyNotAtProviderErrorFilter implements ExceptionFilter {
    private readonly responses = new AllExceptionsFilter();

    catch(error: KeyNotAtProviderError, host: ArgumentsHost): void {
        this.responses.catch(
            new ConflictException(error.message, { cause: error }),
            host,
        );
    }
}
