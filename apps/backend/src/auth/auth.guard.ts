import { type CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtStrategy } from "./jwt.strategy.js";
import { IS_PUBLIC_KEY } from "./public.decorator.js";

/** Requires a valid access token and puts its caller on the request as `user`. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        private readonly jwtStrategy: JwtStrategy,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const isPublic = this.reflector.getAllAndOverride<boolean>(
            IS_PUBLIC_KEY,
            [context.getHandler(), context.getClass()],
        );
        if (isPublic) {
            return true;
        }
        const request = context.switchToHttp().getRequest();
        request.user = await this.jwtStrategy.authenticate(
            request.headers.authorization,
        );
        return true;
    }
}
