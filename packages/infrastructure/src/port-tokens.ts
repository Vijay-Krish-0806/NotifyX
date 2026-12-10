/**
 * Injection tokens for the core ports that InfrastructureModule implements.
 *
 * Core's ports are interfaces, and interfaces do not exist at runtime, so Nest needs a key to
 * find "the UnitOfWork". A service then asks for the port, not the Prisma class:
 *
 *     constructor(@Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork) {}
 *
 * That is dependency inversion in practice: the service depends on core's interface, the
 * module decides which adapter fills it, and a test swaps in a fake by overriding the token.
 *
 * The tokens live here, not in core, because "a key in Nest's container" is a framework
 * concern; core only defines the interfaces.
 */
export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');
export const PASSWORD_HASHER = Symbol('PASSWORD_HASHER');
export const ID_GENERATOR = Symbol('ID_GENERATOR');
export const CLOCK = Symbol('CLOCK');
export const TEMPLATE_RENDERER = Symbol('TEMPLATE_RENDERER');
export const PROVIDER_RESOLVER = Symbol('PROVIDER_RESOLVER');
