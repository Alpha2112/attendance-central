import { Controller, Get, Query, Inject } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { SubdomainService } from './subdomain.service.js';
import { Public } from '../auth/decorators.js';

/**
 * Public workspace resolution (Tenant Workspaces Phase B).
 *
 * The dashboard calls this BEFORE authentication to render tenant branding on a
 * `{tenant}.<root>` host and to show a friendly page for an unknown or suspended
 * workspace. It returns only non-sensitive identity (name + lifecycle status);
 * it never authorizes a request and never exposes tenant data.
 */
@ApiTags('Public')
@Controller(['public', 'api/v1/public'])
export class WorkspaceController {
  constructor(@Inject(SubdomainService) private readonly subdomains: SubdomainService) {}

  @Public()
  @Get('workspace')
  @ApiOperation({ summary: 'Resolve a tenant workspace by subdomain (public, identity only)' })
  public async workspace(
    @Query('subdomain') subdomain?: string,
  ): Promise<{ exists: boolean; subdomain: string | null; name?: string; status?: string }> {
    const normalized = this.subdomains.normalize(subdomain ?? '');
    if (!normalized) return { exists: false, subdomain: null };
    const info = await this.subdomains.lookup(normalized);
    if (!info) return { exists: false, subdomain: normalized };
    return { exists: true, subdomain: normalized, name: info.name, status: info.status };
  }

  @Public()
  @Get('subdomain-check')
  @ApiOperation({ summary: 'Check if a workspace subdomain is valid + available (registration)' })
  public async subdomainCheck(
    @Query('value') value?: string,
  ): Promise<{ available: boolean; normalized: string | null; reason?: string }> {
    let normalized: string;
    try {
      normalized = this.subdomains.validate(value ?? '');
    } catch (err) {
      return {
        available: false,
        normalized: null,
        reason: err instanceof Error ? err.message : 'Invalid workspace address.',
      };
    }
    const available = await this.subdomains.isAvailable(normalized);
    return {
      available,
      normalized,
      reason: available ? undefined : 'That workspace address is already taken.',
    };
  }
}
