import { component } from '../../../core/command.js';
import { confirmAndLock } from '../lockdown-flow.js';

export default component({
  id: 'raid-lockdown',
  permissions: ['Administrator'],
  execute: (ctx, interaction) => confirmAndLock(ctx, interaction, 'Possible raid'),
});
