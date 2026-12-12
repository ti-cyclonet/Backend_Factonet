import { Controller, Get, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PartnersService } from './partners.service';

@Controller('partners')
@UseGuards(JwtAuthGuard)
export class PartnersController {
  constructor(private readonly service: PartnersService) {}

  /** Estado de cuenta del socio de la sesión: clientes, cuotas y liquidaciones. */
  @Get('me')
  me(@Request() req) {
    return this.service.statement(req.user);
  }
}
