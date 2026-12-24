/**
 * Esquemas de entrada da API local (compartilhados entre servidor e interface).
 * O servidor SEMPRE valida com estes esquemas; a interface os usa para feedback
 * imediato no formulário.
 */
import { z } from 'zod';
import { LOSS_REASONS, PAYMENT_METHODS, STATIONS, TICKET_STATUS, HOOKAH_STATUS, CASH_MOVEMENT_TYPES } from './domain';
import { isValidCnpj, isValidCpf, isHexColor, normalizePhoneBR, onlyDigits } from './validators';
import { normalizePixKey, PIX_CITY_MAX, PIX_KEY_TYPES, PIX_NAME_MAX, sanitizePixText } from './pix';
import { EVOLUTION_INSTANCE_RE, normalizeEvolutionUrl } from './whatsapp';

const keys = <T extends Record<string, unknown>>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];

export const zUuid = z.string().uuid();
export const zCents = z.number().int().safe();
export const zPositiveCents = zCents.positive('Informe um valor maior que zero');
export const zMilli = z.number().int().safe();
const trimmed = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

export const zEmail = z.string().trim().toLowerCase().email('E-mail inválido').max(254);
export const zPassword = z.string().min(8, 'A senha deve ter pelo menos 8 caracteres').max(128);

export const zPhone = z
  .string()
  .trim()
  .transform((v, ctx) => {
    if (!v) return null;
    const n = normalizePhoneBR(v);
    if (!n) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Telefone inválido (use DDD + número)' });
      return z.NEVER;
    }
    return n;
  });
export const zOptionalPhone = zPhone.optional().nullable().transform((v) => v ?? null);

export const zOptionalCpf = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (!v) return null;
    if (!isValidCpf(v)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'CPF inválido' });
      return z.NEVER;
    }
    return onlyDigits(v);
  });

export const zOptionalCnpj = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v, ctx) => {
    if (!v) return null;
    if (!isValidCnpj(v)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'CNPJ inválido' });
      return z.NEVER;
    }
    return onlyDigits(v);
  });

export const zColor = z.string().refine(isHexColor, 'Cor inválida (use #RRGGBB)');
export const zStation = z.enum(keys(STATIONS));
export const zPaymentMethod = z.enum(keys(PAYMENT_METHODS));
export const zLossReason = z.enum(keys(LOSS_REASONS));
export const zTicketStatus = z.enum(keys(TICKET_STATUS));
export const zHookahStatus = z.enum(keys(HOOKAH_STATUS));
export const zMeasure = z.enum(['unit', 'volume', 'mass']);

export const addressSchema = z.object({
  street: trimmed(160).default(''),
  number: trimmed(20).default(''),
  complement: trimmed(80).default(''),
  district: trimmed(80).default(''),
  city: trimmed(80).default(''),
  state: trimmed(2).default(''),
  zip: trimmed(9).default(''),
});
export type Address = z.infer<typeof addressSchema>;

export const identitySchema = z.object({
  tradeName: trimmed(80).min(2, 'Informe o nome do estabelecimento'),
  legalName: optionalText(120),
  cnpj: zOptionalCnpj,
  phone: zOptionalPhone,
  address: addressSchema.default({}),
  primaryColor: zColor.default('#0A84FF'),
  secondaryColor: zColor.default('#1C1C1E'),
  instagram: optionalText(80),
  facebook: optionalText(120),
  whatsapp: zOptionalPhone,
  website: optionalText(120),
});
export type IdentityInput = z.infer<typeof identitySchema>;

export const operationSettingsSchema = z.object({
  allowNegativeStock: z.boolean().default(false),
  serviceFeeBp: z.number().int().min(0).max(3000).default(0),
  requireCashSessionForPayments: z.boolean().default(true),
  defaultOpeningBalanceCents: zCents.min(0).default(0),
  defaultGramsPerRosh: z.number().int().min(1_000).max(100_000).default(12_000),
  hookahRequiresCleaning: z.boolean().default(true),
  requireCustomerPhone: z.boolean().default(false),
  requireCustomerCpf: z.boolean().default(false),
  autoPrintOrders: z.boolean().default(true),
  /** Pedido pronto sai sozinho da tela de produção depois de N minutos (0 = só ao marcar entregue). */
  kitchenReadyMinutes: z.number().int().min(0).max(240).default(10),
  pickupPlace: trimmed(40).default('no balcão'),
  tvVoiceEnabled: z.boolean().default(true),
  lowStockAlertsEnabled: z.boolean().default(true),
  /** Senha (PIN) para apagar item da comanda e abrir a Lixeira pelo painel online. */
  deletePin: z.string().trim().regex(/^\d{4,8}$/,'A senha da lixeira deve ter de 4 a 8 números').default('354500'),
});
export type OperationSettings = z.infer<typeof operationSettingsSchema>;

export const zPixKeyType = z.enum(keys(PIX_KEY_TYPES));

/**
 * Pix copia e cola estático. A chave é guardada normalizada (formato do DICT);
 * nome e cidade como digitados — o BR Code remove acentos e trunca na geração.
 * Com o Pix ativo, chave, nome e cidade são obrigatórios.
 */
export const pixSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    keyType: zPixKeyType.default('cnpj'),
    key: z.string().trim().max(100).default(''),
    merchantName: trimmed(60).default(''),
    merchantCity: trimmed(60).default(''),
  })
  .transform((v, ctx) => {
    let key = v.key;
    if (key) {
      const r = normalizePixKey(v.keyType, key);
      if (r.ok) key = r.key;
      else ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['key'], message: r.error });
    } else if (v.enabled) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['key'], message: 'Informe a chave Pix.' });
    }
    if (v.enabled && !sanitizePixText(v.merchantName, PIX_NAME_MAX)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['merchantName'], message: 'Informe o nome do recebedor.' });
    }
    if (v.enabled && !sanitizePixText(v.merchantCity, PIX_CITY_MAX)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['merchantCity'], message: 'Informe a cidade do recebedor.' });
    }
    return { ...v, key };
  });
export type PixSettings = z.infer<typeof pixSettingsSchema>;

/** Consulta do Pix copia e cola: valor em centavos (0 = cliente digita) e comanda opcional (txid). */
export const pixPayloadQuerySchema = z.object({
  amountCents: z.preprocess(
    (v) => (v === undefined || v === null || v === '' ? 0 : Number(v)),
    z.number({ invalid_type_error: 'Valor inválido' }).int('Valor inválido').min(0, 'Valor inválido').max(9_999_999_999, 'Valor muito alto'),
  ),
  comandaId: z.preprocess((v) => (v === '' || v === null ? undefined : v), zUuid.optional()),
});

export const setupSchema = z.object({
  identity: identitySchema,
  owner: z.object({
    name: trimmed(80).min(2, 'Informe o nome do proprietário'),
    email: zEmail,
    password: zPassword,
  }),
  operation: operationSettingsSchema.default({}),
  seedCategories: z.boolean().default(true),
  port: z.number().int().min(1024).max(65535).optional(),
});
export type SetupInput = z.infer<typeof setupSchema>;

export const loginSchema = z.object({
  email: zEmail,
  password: z.string().min(1).max(128),
  deviceLabel: optionalText(60),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: zPassword,
});

export const userCreateSchema = z.object({
  name: trimmed(80).min(2),
  email: zEmail,
  roleId: zUuid,
  grants: z.array(z.string()).default([]),
  denies: z.array(z.string()).default([]),
});

export const userUpdateSchema = z.object({
  name: trimmed(80).min(2).optional(),
  roleId: zUuid.optional(),
  grants: z.array(z.string()).optional(),
  denies: z.array(z.string()).optional(),
  status: z.enum(['active', 'blocked']).optional(),
});

export const roleSchema = z.object({
  name: trimmed(40).min(2),
  description: optionalText(200),
  permissions: z.array(z.string()).default([]),
});

export const categorySchema = z.object({
  name: trimmed(40).min(2),
  station: zStation.default('none'),
  icon: optionalText(30),
  sortOrder: z.number().int().default(0),
  active: z.boolean().default(true),
});

export const componentSchema = z.object({
  /** null = o próprio produto (ex.: "Dose 50 ml" do próprio whisky). */
  productId: zUuid.nullable(),
  qty: zMilli.positive('Quantidade do ingrediente deve ser maior que zero'),
});

/**
 * Ficha técnica de um prato (Fichas técnicas): o que uma unidade sempre consome dos
 * insumos e o que o garçom escolhe no pedido (Bebida: Smirnoff 50 ml ou cachaça 50 ml).
 * Quantidades em milésimos da unidade-base (200 g = 200_000). Insumo repetido soma.
 */
export const recipeSchema = z.object({
  priceCents: zCents.min(0).optional(),
  components: z.array(z.object({
    productId: zUuid,
    qty: zMilli.positive('Quantidade do insumo deve ser maior que zero'),
  })).max(30).default([]),
  /** Escolhas desta apresentação, na ordem. Sem o campo, mantém as atuais. */
  optionGroups: z.array(z.object({ groupId: zUuid, quantity: z.number().int().min(1).max(50).default(1) })).max(10).optional(),
}).refine((r) => r.components.length > 0 || (r.optionGroups?.length ?? 0) > 0, {
  message: 'Adicione ao menos um insumo ou uma escolha à ficha técnica', path: ['components'],
});
export type RecipeInput = z.infer<typeof recipeSchema>;

export const presentationSchema = z.object({
  id: zUuid.optional(),
  name: trimmed(60).min(1),
  priceCents: zCents.min(0),
  components: z.array(componentSchema).default([]),
  menuVisible: z.boolean().default(true),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
  /**
   * Escolhas só desta apresentação, somadas às do produto (ex.: "Dose com
   * energético" pede o energético; a dose pura não). Sem o campo, mantém as atuais.
   */
  optionGroups: z.array(z.object({ groupId: zUuid, quantity: z.number().int().min(1).max(50).default(1) })).max(10).optional(),
  /**
   * Meio a meio: as apresentações que podem ser metade (porção de batata,
   * de polenta…). Cobra a mais cara e baixa metade de cada. Sem o campo, mantém.
   */
  halves: z.array(zUuid).max(30).optional(),
});

/** Entradas aceitam a quantidade em embalagens ou em unidades soltas, nunca as duas. */
const oneQuantity = (v: { packages?: number; qty?: number }) => (v.packages === undefined) !== (v.qty === undefined);
const ONE_QUANTITY = { message: 'Informe a quantidade em embalagens ou em unidades soltas (apenas uma das formas).', path: ['packages'] };

export const productSchema = z.object({
  name: trimmed(80).min(2),
  categoryId: zUuid,
  internalCode: optionalText(30),
  barcode: optionalText(32),
  description: optionalText(400),
  supplierId: zUuid.nullable().optional().transform((v) => v ?? null),
  measure: zMeasure,
  /** Conteúdo de uma embalagem em milli (ex.: garrafa 1 L = 1_000_000). */
  packageQty: zMilli.positive().default(1000),
  packageLabel: optionalText(30),
  /** Nome da unidade avulsa quando a embalagem tem várias ("lata" num fardo de 12). */
  unitLabel: optionalText(30),
  stockTracked: z.boolean().default(true),
  minStock: zMilli.min(0).default(0),
  /** Custo por unidade-base × 10⁴ (opcional; normalmente vem das entradas). */
  unitCostE4: z.number().int().min(0).optional(),
  expiryTracked: z.boolean().default(false),
  menuVisible: z.boolean().default(true),
  station: zStation.nullable().optional().transform((v) => v ?? null),
  active: z.boolean().default(true),
  presentations: z.array(presentationSchema).default([]),
  /** Escolhas pedidas ao lançar (na ordem). Sem o campo, mantém as atuais. */
  optionGroupIds: z.array(zUuid).max(10).optional(),
  /**
   * Escolhas com quantidade (combo: 4 energéticos, 5 gelos do sabor escolhido).
   * Quando enviado, vale no lugar de optionGroupIds.
   */
  optionGroups: z.array(z.object({ groupId: zUuid, quantity: z.number().int().min(1).max(50).default(1) })).max(10).optional(),
  /**
   * Entrada opcional no cadastro inicial, registrada na mesma transação.
   * Informe `packages` (embalagens) OU `qty` (milli, ex.: 30 latas = 30_000).
   */
  initialStock: z.object({
    packages: z.number().positive().max(100_000).optional(),
    qty: zMilli.positive().optional(),
    totalCostCents: zCents.min(0),
    expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }).refine(oneQuantity, ONE_QUANTITY).optional(),
});
export type ProductInput = z.infer<typeof productSchema>;

export const supplierSchema = z.object({
  name: trimmed(80).min(2),
  cnpj: zOptionalCnpj,
  phone: zOptionalPhone,
  email: zEmail.optional().nullable().or(z.literal('')).transform((v) => v || null),
  contactName: optionalText(80),
  notes: optionalText(400),
  active: z.boolean().default(true),
});

export const purchaseSchema = z.object({
  supplierId: zUuid.nullable().optional().transform((v) => v ?? null),
  invoiceNumber: optionalText(40),
  purchasedAt: z.string().datetime().optional(),
  notes: optionalText(400),
  attachmentId: zUuid.nullable().optional().transform((v) => v ?? null),
  items: z
    .array(
      z.object({
        productId: zUuid,
        /** Número de embalagens (pode ser fracionário, ex.: 0,5 kg). */
        packages: z.number().positive().max(100_000).optional(),
        /** Alternativa a `packages`: quantidade total em milli (ex.: 30 latas = 30_000; 2.500 ml = 2_500_000). */
        qty: zMilli.positive().optional(),
        /** Tamanho de cada embalagem em milli (permite 50 g e 100 g do mesmo produto). Padrão: o do cadastro. */
        packageQty: zMilli.positive().optional(),
        totalCostCents: zCents.min(0),
        expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().transform((v) => v ?? null),
        lotCode: optionalText(40),
      }).refine(oneQuantity, ONE_QUANTITY),
    )
    .min(1, 'Inclua ao menos um item'),
});

export const adjustmentSchema = z.object({
  productId: zUuid,
  /** Novo saldo contado (milli). */
  countedQty: zMilli,
  reason: trimmed(200).min(3, 'Informe o motivo do ajuste'),
});

export const inventorySchema = z.object({
  notes: optionalText(400),
  items: z.array(z.object({ productId: zUuid, countedQty: zMilli.min(0) })).min(1),
});

/** Conta mestre: apagar os dados de teste (vendas, caixas, estoque e, se quiser, os produtos). */
export const testDataResetSchema = z.object({
  password: z.string().min(1, 'Digite a sua senha.').max(200),
  confirm: z.string().transform((v) => v.trim().toUpperCase()).refine((v) => v === 'APAGAR', 'Digite APAGAR para confirmar.'),
  /** Mantém o cadastro dos produtos e só zera o estoque. */
  keepProducts: z.boolean().default(false),
});

/** Planilha de produtos e contagem (CSV). Sem `commit`, só confere e devolve a prévia. */
export const stockImportSchema = z.object({
  csv: z.string().min(1, 'A planilha está vazia.').max(1_500_000, 'Planilha grande demais: divida em partes.'),
  commit: z.boolean().default(false),
});

export const zCardNumber = z.number().int('Número do cartão inválido').min(1, 'Número do cartão inválido').max(99_999, 'Número do cartão inválido');

export const comandaOpenSchema = z
  .object({
    customerName: trimmed(80).default(''),
    /** Número do cartão/comanda física (opcional). Único entre as comandas abertas. */
    cardNumber: zCardNumber.nullable().optional().transform((v) => v ?? null),
    customerPhone: zOptionalPhone,
    customerCpf: zOptionalCpf,
    table: optionalText(20),
    responsibleUserId: zUuid.optional(),
    /** Consumo de funcionário: quem pegou. Não é cobrado e não entra nas vendas. */
    staffUserId: zUuid.optional(),
    notes: optionalText(200),
    clientRequestId: zUuid.optional(),
  })
  .refine((v) => v.customerName.length > 0 || v.cardNumber !== null || !!v.staffUserId, { message: 'Informe o nome do cliente ou o número do cartão', path: ['customerName'] });

export const comandaEditSchema = z
  .object({
    customerName: trimmed(80).default(''),
    cardNumber: zCardNumber.nullable().optional().transform((v) => v ?? null),
    table: optionalText(20),
    notes: optionalText(200),
    expectedVersion: z.number().int(),
  })
  .refine((v) => v.customerName.length > 0 || v.cardNumber !== null, { message: 'Informe o nome do cliente ou o número do cartão', path: ['customerName'] });

/**
 * Escolha feita no pedido (ex.: Energético → Red Bull Tropical). Nos combos que pedem
 * várias unidades (4 gelos), dá para dividir entre opções: 2 de coco + 2 de maracujá,
 * cada uma com sua `quantity`. Sem `quantity`, a opção leva todas as unidades.
 */
export const orderOptionSchema = z.object({ groupId: zUuid, choiceId: zUuid, quantity: z.number().int().min(1).max(50).optional() });

export const orderItemSchema = z.object({
  presentationId: zUuid,
  quantity: z.number().int().min(1).max(99),
  notes: optionalText(140),
  options: z.array(orderOptionSchema).max(20).default([]),
  /** Meio a meio: as duas metades escolhidas (apresentações). */
  halves: z.array(zUuid).max(2).default([]),
});

/**
 * Opção de uma escolha do pedido: nome, acréscimo no preço e o que sai do
 * estoque (ex.: 1 lata de Red Bull = 1.000; 50 ml de gin = 50.000).
 */
export const optionChoiceSchema = z
  .object({
    id: zUuid.optional(),
    name: trimmed(40).min(1, 'Informe o nome da opção'),
    priceDeltaCents: zCents.min(0).max(1_000_000).default(0),
    productId: zUuid.nullable().optional().transform((v) => v ?? null),
    qty: zMilli.min(0).default(0),
    active: z.boolean().default(true),
  })
  .refine((c) => !c.productId || c.qty > 0, { message: 'Informe quanto sai do estoque', path: ['qty'] });

/** Escolha do pedido (ex.: "Energético", "Gelo", "Sabor do gin"), usada em vários produtos. */
export const optionGroupSchema = z.object({
  name: trimmed(40).min(1, 'Informe o nome da escolha'),
  /** Obrigatória: o pedido só entra com uma opção escolhida. */
  required: z.boolean().default(true),
  active: z.boolean().default(true),
  choices: z.array(optionChoiceSchema).min(1, 'Cadastre ao menos uma opção').max(40),
});
export type OptionGroupInput = z.infer<typeof optionGroupSchema>;

export const orderCreateSchema = z.object({
  comandaId: zUuid,
  /** Gerado no dispositivo; repetir o envio com o mesmo id não duplica o pedido. */
  clientRequestId: zUuid,
  items: z.array(orderItemSchema).min(1, 'Adicione ao menos um item').max(60),
  notes: optionalText(200),
});

export const cancelItemSchema = z.object({
  reason: trimmed(200).min(3, 'Informe a justificativa'),
  returnToStock: z.boolean().default(true),
});

/**
 * Troca de um item lançado (acabou a água: vai a com gás; outro energético):
 * o item sai (volta ao estoque) e os novos entram num pedido.
 */
export const swapItemSchema = z.object({
  clientRequestId: zUuid,
  items: z.array(orderItemSchema).min(1, 'Escolha o que entra no lugar').max(30),
  reason: optionalText(120),
  returnToStock: z.boolean().default(true),
});

export const versionSchema = z.object({ expectedVersion: z.number().int().min(1) });

export const transferSchema = versionSchema.extend({ table: trimmed(20).min(1) });

export const moveItemsSchema = versionSchema.extend({
  itemIds: z.array(zUuid).min(1),
  targetComandaId: zUuid,
});

export const discountSchema = versionSchema.extend({
  discountCents: zCents.min(0),
  reason: trimmed(200).min(3),
});

/** Funcionário pede desconto ao proprietário (quem aplica é só ele). */
export const discountRequestSchema = z.object({
  clientRequestId: zUuid,
  discountCents: zCents.min(1, 'Informe o valor do desconto'),
  reason: trimmed(200).min(3, 'Informe o motivo'),
});

export const discountDecisionSchema = z.object({ note: optionalText(200) });

export const serviceFeeSchema = versionSchema.extend({ serviceFeeBp: z.number().int().min(0).max(3000) });

export const paymentSchema = z.object({
  comandaId: zUuid,
  method: zPaymentMethod,
  amountCents: zPositiveCents,
  /** Valor entregue pelo cliente (dinheiro), para cálculo de troco. */
  receivedCents: zCents.min(0).optional(),
  payerLabel: optionalText(40),
  clientRequestId: zUuid,
});

export const reversePaymentSchema = z.object({ reason: trimmed(200).min(3) });

// ------------------------------------------------- correções da conta mestre

const zOverrideReason = trimmed(200).min(3, 'Informe o motivo da correção');
export const overrideReasonSchema = z.object({ reason: zOverrideReason });
export const overrideDeleteSchema = z.object({ reason: zOverrideReason, returnToStock: z.boolean().default(true) });
export const overrideItemSchema = z.object({
  quantity: z.number().int().min(1).max(999),
  unitPriceCents: zCents.min(0),
  reason: zOverrideReason,
});
export const overridePaymentSchema = z.object({ method: zPaymentMethod, amountCents: zPositiveCents, reason: zOverrideReason });
export const overrideCashMovementSchema = z.object({ amountCents: zPositiveCents, description: trimmed(200).min(3), reason: zOverrideReason });
export const overrideCashSessionSchema = z.object({
  openingBalanceCents: zCents.min(0).optional(),
  countedCashCents: zCents.min(0).nullable().optional(),
  reason: zOverrideReason,
});

/** Venda rápida (balcão): itens + pagamento na hora; o cliente é chamado pelo nome na TV. */
export const quickSaleSchema = z.object({
  clientRequestId: zUuid,
  customerName: trimmed(60).default(''),
  items: z.array(orderItemSchema).min(1, 'Adicione ao menos um item').max(60),
  payments: z
    .array(z.object({ method: zPaymentMethod, amountCents: zPositiveCents, receivedCents: zCents.min(0).optional() }))
    .min(1, 'Informe o pagamento')
    .max(6),
  notes: optionalText(200),
  /** Sem valor: vale o liga/desliga lembrado do comprovante. */
  printReceipt: z.boolean().optional(),
});

export const closeComandaSchema = versionSchema;
export const cancelComandaSchema = versionSchema.extend({
  reason: trimmed(200).min(3),
  returnToStock: z.boolean().default(true),
});

export const cashOpenSchema = z.object({
  openingBalanceCents: zCents.min(0),
  notes: optionalText(200),
});

export const cashMovementSchema = z.object({
  type: z.enum(keys(CASH_MOVEMENT_TYPES)),
  amountCents: zPositiveCents,
  reason: trimmed(200).min(3, 'Informe o motivo'),
  attachmentId: zUuid.nullable().optional().transform((v) => v ?? null),
  clientRequestId: zUuid,
});

export const cashCloseSchema = z.object({
  countedCashCents: zCents.min(0),
  notes: optionalText(400),
});

export const lossSchema = z.object({
  productId: zUuid,
  qty: zMilli.positive('Quantidade deve ser maior que zero'),
  /** Unidade em que o usuário informou (apenas exibição: un, ml, l, g, kg). */
  unit: z.enum(['un', 'ml', 'l', 'g', 'kg']),
  reason: zLossReason,
  occurredAt: z.string().datetime().optional(),
  notes: optionalText(400),
  attachmentId: zUuid.nullable().optional().transform((v) => v ?? null),
  clientRequestId: zUuid.optional(),
});
export type LossInput = z.infer<typeof lossSchema>;

export const lossResolveSchema = z.object({
  action: z.enum(['apply_available', 'apply_full', 'reject']),
  note: trimmed(200).min(3),
});

export const hookahSchema = z.object({
  code: trimmed(20).min(1),
  model: trimmed(60).default(''),
  /** Legado: o preço agora vem da tabela única (hookahPricingSchema). */
  pricingMode: z.enum(['fixed', 'per_period']).default('fixed'),
  priceCents: zCents.min(0).default(0),
  periodMinutes: z.number().int().min(5).max(1440).default(60),
  toleranceMinutes: z.number().int().min(0).max(120).default(10),
  notes: optionalText(400),
  active: z.boolean().default(true),
});

export const essenceUseSchema = z.object({ productId: zUuid, qty: zMilli.positive() });

/**
 * Tabela de preços do narguilé (uma só para a casa, fácil de alterar):
 *  - aluguel: aparelho da casa, já inclui a 1ª essência e o carvão;
 *  - troca de rosh: nova essência/carvão no aparelho da casa;
 *  - rosh do narguilé próprio: cliente traz o aparelho e compra essência + carvão.
 * Essências não têm preço de venda: só controlam estoque e custo.
 */
/** Liga/desliga uma essência na lista do aluguel (PC e celular). */
export const hookahFlavorToggleSchema = z.object({ productId: zUuid, on: z.boolean() });

/** Sabores do aluguel, na ordem, cada um ligado a uma essência de venda. */
export const hookahFlavorsSchema = z.object({
  flavors: z.array(z.object({ productId: zUuid, name: trimmed(60).min(1, 'Dê um nome para o sabor.') })).max(300),
});

export const hookahPricingSchema = z.object({
  rentalCents: zCents.min(0).default(2000),
  roshSwapCents: zCents.min(0).default(1000),
  ownRoshCents: zCents.min(0).default(1500),
});
export type HookahPricingTable = z.infer<typeof hookahPricingSchema>;

export const hookahStartSchema = z
  .object({
    /** 'house' = aluguel do narguilé do bar; 'own' = narguilé do cliente. */
    mode: z.enum(['house', 'own']).default('house'),
    /** Aparelho da casa. Opcional: sem ele, o aluguel não prende nenhum aparelho da lista. */
    hookahId: zUuid.nullable().optional().transform((v) => v ?? null),
    /** Identificação do narguilé próprio (ex.: "do Pedro", "preto"). */
    ownLabel: optionalText(40),
    comandaId: zUuid,
    essences: z.array(essenceUseSchema).default([]),
    coalProductId: zUuid.nullable().optional().transform((v) => v ?? null),
    coalUnits: z.number().int().min(0).max(50).default(0),
    notes: optionalText(200),
    clientRequestId: zUuid,
  });

export const hookahRoshSchema = z.object({
  essences: z.array(essenceUseSchema).default([]),
  coalProductId: zUuid.nullable().optional().transform((v) => v ?? null),
  coalUnits: z.number().int().min(0).max(50).default(0),
  /** Troca cortesia: registra o consumo sem cobrar. */
  charge: z.boolean().default(true),
  clientRequestId: zUuid.optional(),
});

export const hookahFinishSchema = z.object({
  sendToCleaning: z.boolean().default(true),
  notes: optionalText(200),
});

export const hookahStatusSchema = z.object({
  status: zHookahStatus,
  notes: optionalText(200),
});

export const ticketStatusSchema = z.object({ status: zTicketStatus });

export const printerSchema = z.object({
  name: trimmed(40).min(1),
  transport: z.enum(['network', 'windows', 'file']),
  host: optionalText(120),
  port: z.number().int().min(1).max(65535).default(9100),
  windowsName: optionalText(120),
  filePath: optionalText(260),
  paper: z.union([z.literal(58), z.literal(80)]).default(80),
  codepage: z.enum(['cp850', 'cp860', 'ascii']).default('cp850'),
  stations: z.array(zStation).default([]),
  printReceipts: z.boolean().default(false),
  autoPrint: z.boolean().default(true),
  beep: z.boolean().default(false),
  /** Imprime o QR Code do Pix na conta (desative em impressoras sem suporte a QR). */
  printQr: z.boolean().default(true),
  /**
   * Impressora do caixa: imprime o ticket de cada pedido (venda rápida e
   * comandas) para o cliente retirar e cobre os setores sem impressora própria.
   */
  cashier: z.boolean().default(false),
  active: z.boolean().default(true),
});
export type PrinterInput = z.infer<typeof printerSchema>;

export const tvApproveSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos'),
  name: trimmed(40).default('TV'),
});

/**
 * Modos de anúncios da TV de retirada:
 *  - off: somente o painel de pedidos;
 *  - carousel: alterna painel (N s) e anúncios (M s ou um vídeo inteiro);
 *  - ads_first: anúncios o tempo todo; o painel aparece só quando alguém é chamado.
 */
export const TV_ADS_MODES = ['off', 'carousel', 'ads_first'] as const;
export type TvAdsMode = (typeof TV_ADS_MODES)[number];

const seconds = (min: number, max: number, def: number) =>
  z.number({ invalid_type_error: 'Informe os segundos' }).int('Use segundos inteiros').min(min, `Mínimo de ${min} segundos`).max(max, `Máximo de ${max} segundos`).default(def);

/**
 * Exibição da TV de retirada (som da chamada e anúncios). Guardada como JSON
 * nas configurações e entregue à TV junto com o painel.
 */
export const tvDisplaySettingsSchema = z.object({
  /** Volume do toque de atenção e da voz (0–100%). */
  volume: z.number().int().min(0, 'Volume entre 0 e 100%').max(100, 'Volume entre 0 e 100%').default(100),
  /** Quantas vezes o toque de atenção soa antes da voz. */
  chimeRepeat: z.number().int().min(1, 'Entre 1 e 5 toques').max(5, 'Entre 1 e 5 toques').default(2),
  /** Quantas vezes a chamada completa (toque + voz) é feita. */
  callRepeat: z.number().int().min(1, 'Entre 1 e 3 vezes').max(3, 'Entre 1 e 3 vezes').default(1),
  adsMode: z.enum(TV_ADS_MODES).default('off'),
  /** Carrossel: tempo exibindo os pedidos. */
  boardSeconds: seconds(5, 600, 20),
  /** Carrossel: tempo de anúncios (um vídeo em andamento sempre termina). */
  adsSeconds: seconds(5, 600, 30),
  /** Anúncios primeiro: tempo exibindo os pedidos depois de uma chamada. */
  boardAfterCallSeconds: seconds(5, 300, 20),
  /** Faixa com os nomes "Pronto para retirar" sobre os anúncios. */
  readyTicker: z.boolean().default(true),
  /** Som dos vídeos (desligado por padrão). */
  videoSound: z.boolean().default(false),
  videoVolume: z.number().int().min(0, 'Volume entre 0 e 100%').max(100, 'Volume entre 0 e 100%').default(60),
  /** Minutos que um pedido pronto fica na TV depois de ficar pronto/ser chamado (0 = até marcar entregue). */
  readyMinutes: z.number().int().min(0, 'Entre 0 e 120 minutos').max(120, 'Entre 0 e 120 minutos').default(10),
  /** Setores cujos pedidos aparecem no telão (padrão: só a cozinha; bebidas saem na hora no balcão). */
  stations: z.array(z.enum(['kitchen', 'bar'])).min(1, 'Escolha ao menos um setor').default(['kitchen']),
});
export type TvDisplaySettings = z.infer<typeof tvDisplaySettingsSchema>;

/** Edição de um anúncio (foto ou vídeo) da TV. */
export const tvMediaUpdateSchema = z.object({
  title: trimmed(80).optional(),
  /** Tempo de exibição de fotos (vídeos tocam até o fim). */
  durationSeconds: z.number().int().min(3, 'Mínimo de 3 segundos').max(300, 'Máximo de 300 segundos').optional(),
  enabled: z.boolean().optional(),
});
export type TvMediaUpdate = z.infer<typeof tvMediaUpdateSchema>;

/** Nova ordem dos anúncios (ids na ordem de exibição). */
export const tvMediaOrderSchema = z.object({ ids: z.array(zUuid).min(1).max(500) });

const asciiOnly = (v: unknown) => (typeof v === 'string' ? v.replace(/[^\x21-\x7E]/g, '') : v);

export const cloudConnectSchema = z.object({
  /** Vazios = nuvem padrão do RupBar. */
  // Valores colados de chats/PDFs podem trazer caracteres invisíveis: URL e chave são ASCII puro.
  supabaseUrl: z.preprocess(asciiOnly, z.string().url('URL do projeto inválida (ex.: https://xxxx.supabase.co)').or(z.literal('')).default('')),
  anonKey: z.preprocess(asciiOnly, z.string().min(20, 'Chave pública incompleta').or(z.literal('')).default('')),
  email: zEmail,
  password: z.string().min(1).max(128),
});

/** Texto vazio vira "não informado" (mantém o valor já salvo). */
const blankAsUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

/**
 * Dados da Evolution API. Todos opcionais: o que não vier mantém o valor salvo
 * (a chave nunca volta para a tela, então "em branco" = manter).
 */
export const evolutionCredentialsSchema = z.object({
  baseUrl: z.preprocess(
    (v) => blankAsUndefined(typeof v === 'string' ? normalizeEvolutionUrl(v) : v),
    z
      .string()
      .max(300)
      .url('Endereço da Evolution inválido (ex.: https://evo.seudominio.com.br)')
      .refine((v) => /^https?:\/\//i.test(v), 'O endereço deve começar com http:// ou https://')
      .optional(),
  ),
  apiKey: z.preprocess((v) => blankAsUndefined(asciiOnly(v)), z.string().max(400, 'Chave da API muito longa').optional()),
  instance: z.preprocess(
    blankAsUndefined,
    z.string().trim().regex(EVOLUTION_INSTANCE_RE, 'Nome da instância: use letras, números, "-" ou "_", sem espaços (ex.: rupbar)').optional(),
  ),
});
export type EvolutionCredentialsInput = z.infer<typeof evolutionCredentialsSchema>;

/** Quais avisos o proprietário quer receber. */
export const whatsappAlertsSchema = z.object({ stockLow: z.boolean(), cashClosed: z.boolean() }).partial();

export const whatsappSchema = z.object({
  provider: z.enum(['disabled', 'meta', 'twilio', 'webhook', 'evolution']),
  ownerPhone: zOptionalPhone,
  meta: z
    .object({
      phoneNumberId: trimmed(40),
      accessToken: z.string().max(400),
      /** Mensagens iniciadas pela empresa exigem modelo aprovado na Meta. */
      templateName: trimmed(80),
      templateLanguage: trimmed(10),
    })
    .partial()
    .optional(),
  twilio: z.object({ accountSid: trimmed(64), authToken: z.string().max(128), from: trimmed(32) }).partial().optional(),
  webhook: z.object({ url: z.string().trim().url(), token: z.string().max(400) }).partial().optional(),
  evolution: evolutionCredentialsSchema.optional(),
  alerts: whatsappAlertsSchema.optional(),
});
export type WhatsAppInput = z.infer<typeof whatsappSchema>;

/** Mensagem de teste: telefone digitado na tela ou, em branco, o do proprietário. */
export const whatsappSendTestSchema = z.object({ phone: zOptionalPhone }).partial();

// ------------------------------------------------ comandos do painel online
// O PC confere de novo cada comando vindo da nuvem (dados de fora).

export const remoteComandaOpenSchema = z.object({
  customerName: trimmed(80).default(''),
  cardNumber: zCardNumber.nullable().optional().transform((v) => v ?? null),
  table: optionalText(20),
});
export const remoteOrderSchema = z.object({
  comandaId: zUuid,
  items: z.array(z.object({
    presentationId: zUuid, quantity: z.number().int().min(1).max(99), notes: optionalText(140),
    // Combo pelo painel: energético/gelo escolhidos (o PC confere tudo de novo).
    options: z.array(orderOptionSchema).max(20).default([]),
  })).min(1).max(30),
});
export const remoteItemCancelSchema = z.object({
  itemId: zUuid,
  reason: trimmed(200).min(3, 'Informe o motivo'),
  /** false = o item sai mas o estoque continua baixado (consumo/cortesia). */
  returnToStock: z.boolean().default(true),
  /** Senha da lixeira (quando o apagar vem pelo painel com a tranca). */
  pin: z.string().trim().max(8).optional(),
});
export const remoteCashOpenSchema = z.object({ openingBalanceCents: zCents.min(0) });
export const remoteCashCloseSchema = z.object({ countedCashCents: zCents.min(0), notes: optionalText(400) });
/** Sangria (tirar dinheiro) ou suprimento (pôr troco) pelo painel, no caixa aberto. */
export const remoteCashMovementSchema = z.object({
  type: z.enum(['withdrawal', 'supply']),
  amountCents: zPositiveCents,
  reason: trimmed(200).min(3, 'Informe o motivo'),
});
export const remoteUserRemoveSchema = z.object({ userId: zUuid });
export const remoteProductActiveSchema = z.object({ productId: zUuid, active: z.boolean() });
/** Desconto dado pelo proprietário no painel (0 tira o desconto). */
export const remoteDiscountSchema = z.object({ comandaId: zUuid, discountCents: zCents.min(0), reason: trimmed(200).min(3, 'Informe o motivo') });
/**
 * Encerrar comanda pelo painel: recebe o que falta (uma ou mais formas de pagamento)
 * e encerra, tudo de uma vez. Sem pagamentos quando já está pago ou é de funcionário.
 */
export const remoteComandaCloseSchema = z.object({
  comandaId: zUuid,
  payments: z.array(z.object({ method: zPaymentMethod, amountCents: zPositiveCents })).max(10).default([]),
});
/** Entrada de estoque pelo painel: quantidade total (milli) e quanto pagou no total. */
export const remoteStockEntrySchema = z.object({
  productId: zUuid,
  qty: zMilli.positive('Informe a quantidade que chegou'),
  totalCostCents: zCents.min(0),
  invoiceNumber: optionalText(40),
});
/**
 * Alteração rápida de um produto (painel online): preços das apresentações e/ou o
 * estoque mínimo, sem mexer no resto do cadastro.
 */
export const productQuickUpdateSchema = z.object({
  productId: zUuid,
  minStock: zMilli.min(0).optional(),
  prices: z.array(z.object({ presentationId: zUuid, priceCents: zCents.min(0) })).max(30).optional(),
}).refine((u) => u.minStock !== undefined || (u.prices?.length ?? 0) > 0, { message: 'Nada para alterar' });
/** Resposta do proprietário a um pedido de desconto. */
export const remoteDiscountDecisionSchema = z.object({ requestId: zUuid, note: optionalText(200) });
