import { Module } from '@nestjs/common';
import { ConfigModule } from './modules/config/config.module.js';
import { LoggingModule } from './modules/logging/logging.module.js';
import { DatabaseModule } from './modules/database/database.module.js';
import { RedisModule } from './modules/redis/redis.module.js';
import { KafkaModule } from './modules/kafka/kafka.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { DevicesModule } from './modules/devices/devices.module.js';
import { MappingsModule } from './modules/mappings/mappings.module.js';
import { PunchesModule } from './modules/punches/punches.module.js';
import { IntegrationsModule } from './modules/integrations/integrations.module.js';
import { RegistryModule } from './modules/registry/registry.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { RolesModule } from './modules/roles/roles.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { RecoveryModule } from './modules/recovery/recovery.module.js';
import { MailerModule } from './modules/mailer/mailer.module.js';
import { TokensModule } from './modules/tokens/tokens.module.js';
import { RegistrationModule } from './modules/registration/registration.module.js';
import { TenantManagementModule } from './modules/tenant-management/tenant-management.module.js';
import { EntitlementsModule } from './modules/entitlements/entitlements.module.js';
import { PlansModule } from './modules/plans/plans.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { ActivationCodesModule } from './modules/activation-codes/activation-codes.module.js';
import { PlatformModule } from './modules/platform/platform.module.js';
import { WorkspacesModule } from './modules/workspaces/workspaces.module.js';

@Module({
  imports: [
    ConfigModule,
    LoggingModule,
    DatabaseModule,
    RedisModule,
    KafkaModule,
    // AuthModule registers the global JwtAuthGuard + PermissionsGuard.
    AuthModule,
    // AuditModule registers the global audit interceptor + AuditService.
    AuditModule,
    HealthModule,
    DevicesModule,
    MappingsModule,
    PunchesModule,
    IntegrationsModule,
    RegistryModule,
    UsersModule,
    RolesModule,
    SettingsModule,
    RecoveryModule,
    // SaaS Phase 2 — onboarding: global mailer + tokens, registration flows.
    MailerModule,
    TokensModule,
    RegistrationModule,
    // SaaS Phase 2.5 — platform-admin tenant management console.
    TenantManagementModule,
    // SaaS Phase 3 — subscription plans & entitlement enforcement.
    EntitlementsModule,
    PlansModule,
    // SaaS Phase 4 — tenant-aware dashboard summary + usage.
    DashboardModule,
    // SaaS Phase 5 — billing (simulated gateway) + activation codes.
    PaymentsModule,
    ActivationCodesModule,
    // SaaS Phase 6 — super-admin platform: analytics, audit, health, settings,
    // read-only impersonation.
    PlatformModule,
    // Global Workspace Switcher — read-only workspace discovery for the switcher.
    WorkspacesModule,
  ],
})
export class AppModule {}
