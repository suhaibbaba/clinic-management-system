import { createZodDto } from "nestjs-zod";
import { z } from "zod";

export class HubClientParamDto extends createZodDto(z.object({ id: z.uuid() })) {}
