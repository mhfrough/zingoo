import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Request, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Read, Roles, Write } from '../auth/roles.decorator';
import { SignDto } from '../finance/finance.dto';
import { CreatePaymentRequestDto, PayRequestDto } from './payment-requests.dto';
import { PaymentRequestsService } from './payment-requests.service';
import { ReasonDto } from './production-orders.dto';

/** who may raise or withdraw a request: the manufacturer itself, or staff for it */
const FACTORY = ['Admin', 'Manufacturing', 'Manufacturer'] as const;

/**
 * Manufacturer payment requests. The manufacturer (or staff for it) asks for the advance or the balance of an
 * accepted order; Finance signs (one or two seats, by the approval threshold), rejects, or pays. A manufacturer
 * login only sees its own requests.
 */
@ApiTags('manufacturer-payment-requests')
@Controller('mfr-payment-requests')
export class PaymentRequestsController {
  constructor(private readonly service: PaymentRequestsService) {}

  @Get()
  @Read('manufacturing', 'finance', 'factory')
  @ApiQuery({ name: 'manufacturerId', required: false })
  list(@Request() req: any, @Query('manufacturerId') manufacturerId?: string) {
    return this.service.list(req.user, manufacturerId || undefined);
  }

  @Get('position')
  @Read('manufacturing', 'finance', 'factory')
  @ApiQuery({ name: 'manufacturerId', required: false })
  @ApiOperation({ summary: 'Per order: value, advance, asked for, approved, paid and still to pay' })
  position(@Request() req: any, @Query('manufacturerId') manufacturerId?: string) {
    return this.service.position(req.user, manufacturerId || undefined);
  }

  @Get('statement')
  @Read('manufacturing', 'finance', 'factory')
  @ApiQuery({ name: 'manufacturerId', required: false })
  @ApiOperation({ summary: 'Goods received and payments made, with a running balance' })
  statement(@Request() req: any, @Query('manufacturerId') manufacturerId?: string) {
    return this.service.statement(req.user, manufacturerId || undefined);
  }

  @Post()
  @Roles(...FACTORY)
  @ApiOperation({ summary: 'Ask for the advance or the balance of an accepted order' })
  create(@Request() req: any, @Body() dto: CreatePaymentRequestDto) {
    return this.service.create(req.user, dto);
  }

  @Post(':id/withdraw')
  @Roles(...FACTORY)
  withdraw(@Request() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.withdraw(req.user, id);
  }

  @Post(':id/sign')
  @Write('finance')
  @ApiOperation({ summary: 'Sign as seat A or B (needs a matching seat on your user)' })
  sign(@Request() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SignDto) {
    return this.service.sign(id, dto.seat, req.user);
  }

  @Post(':id/reject')
  @Write('finance')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @Request() req: any) {
    return this.service.reject(id, dto.reason, req.user);
  }

  @Get('payments/:pid/proof')
  @Read('manufacturing', 'finance', 'factory')
  @ApiOperation({ summary: 'The proof of one payment (the manufacturer sees the proofs of payments on its own invoices)' })
  async proof(@Request() req: any, @Param('pid', ParseUUIDPipe) pid: string, @Res() res: Response) {
    const a = await this.service.proof(req.user, pid);
    res.set({
      'Content-Type': a.mime,
      'Content-Length': String(a.size),
      'Content-Disposition': `attachment; filename="${encodeURIComponent(a.name)}"; filename*=UTF-8''${encodeURIComponent(a.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=0, no-store',
    });
    res.end(a.data);
  }

  @Post(':id/pay')
  @Write('finance')
  @ApiOperation({ summary: 'Pay an approved request, fully or partly' })
  pay(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PayRequestDto, @Request() req: any) {
    return this.service.pay(id, dto, req.user);
  }
}
