import { component } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { MEMBER_ACTIONS, type MemberAction } from '../moderation-service.js';
import { reasonForm } from '../reason-form.js';

/** Buttons under a suspicious join alert. The service checks the exact permission when the form is sent. */
export default component({
  id: 'moderate-open',
  permissions: ['ModerateMembers'],
  async execute(_ctx, interaction, [action, userId]) {
    if (!MEMBER_ACTIONS.includes(action as MemberAction) || !userId) throw new UserError('Unknown action.');
    await interaction.showModal(reasonForm(action as MemberAction, userId));
  },
});
