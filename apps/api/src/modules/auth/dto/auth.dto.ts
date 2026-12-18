import { ApiProperty } from '@nestjs/swagger';

export class LoginDto {
  @ApiProperty({ example: 'superadmin@techive.local' })
  email!: string;

  @ApiProperty({ example: 'ChangeMe#123' })
  password!: string;

  @ApiProperty({ required: false, description: 'Remember this device for 30 days' })
  remember?: boolean;
}

export class ChangePasswordDto {
  @ApiProperty()
  currentPassword!: string;

  @ApiProperty({ minLength: 8 })
  newPassword!: string;
}
