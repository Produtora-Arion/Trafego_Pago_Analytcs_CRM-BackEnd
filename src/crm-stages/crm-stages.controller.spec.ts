import { Test, TestingModule } from '@nestjs/testing';
import { CrmStagesController } from './crm-stages.controller';
import { NotFoundException } from '@nestjs/common';
import { CrmStagesService } from './crm-stages.service';
import { CrmBoardsService } from './crm-boards.service';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';

/** Mesmo contrato de isolamento testado em leads.controller.spec.ts, aplicado às etapas do CRM. */
describe('CrmStagesController — isolamento multi-tenant', () => {
  let controller: CrmStagesController;
  let service: { findAll: jest.Mock; create: jest.Mock; reorder: jest.Mock };
  let boards: { chave: jest.Mock };

  const CLIENT_OWN = '1111111111';
  const OTHER_CUSTOMER = '2222222222';
  const clientReq = { user: { role: 'client', customerId: CLIENT_OWN } };

  beforeEach(async () => {
    service = {
      findAll: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
      reorder: jest.fn().mockResolvedValue(undefined),
    };

    boards = { chave: jest.fn().mockResolvedValue(null) };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CrmStagesController],
      providers: [
        { provide: CrmStagesService, useValue: service },
        { provide: CrmBoardsService, useValue: boards },
      ],
    })
      .overrideGuard(SupabaseAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(CrmStagesController);
  });

  it('cliente sem customerId na query recebe só as próprias etapas', async () => {
    await controller.findAll(undefined as any, undefined, clientReq);
    expect(service.findAll).toHaveBeenCalledWith(CLIENT_OWN, null);
  });

  it('cliente tentando listar etapas de outro cliente é ignorado', async () => {
    await controller.findAll(OTHER_CUSTOMER, undefined, clientReq);
    expect(service.findAll).toHaveBeenCalledWith(CLIENT_OWN, null);
  });

  it('cliente pedindo o CRM de outro cliente recebe erro, e não as etapas', async () => {
    boards.chave.mockRejectedValue(new NotFoundException());
    await expect(controller.findAll(OTHER_CUSTOMER, '99', clientReq)).rejects.toThrow(NotFoundException);
    expect(boards.chave).toHaveBeenCalledWith(CLIENT_OWN, '99');
    expect(service.findAll).not.toHaveBeenCalled();
  });

  it('cliente criando etapa pra outro customerId é forçado pro próprio', async () => {
    await controller.create({ customerId: OTHER_CUSTOMER, label: 'Nova', color: '#000' }, clientReq);
    expect(service.create).toHaveBeenCalledWith(CLIENT_OWN, 'Nova', '#000', false, null);
  });

  it('cliente reordenando etapas é forçado pro próprio customerId', async () => {
    await controller.reorder({ customerId: OTHER_CUSTOMER, orderedIds: [1, 2, 3] }, clientReq);
    expect(service.reorder).toHaveBeenCalledWith(CLIENT_OWN, [1, 2, 3]);
  });
});
