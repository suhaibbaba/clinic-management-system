import { SetMetadata } from "@nestjs/common";

export const NOT_FOR_SUPPORT_KEY = "notForSupport";

export const NotForSupport = (): MethodDecorator & ClassDecorator =>
  SetMetadata(NOT_FOR_SUPPORT_KEY, true);
