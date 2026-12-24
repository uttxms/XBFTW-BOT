import { component } from '../../../core/command.js';
import { confirm, embed, success } from '../../../core/ui.js';

export default component({
  id: 'recovery',
  permissions: ['Administrator'],
  async execute({ recovery }, interaction, [decision, idText]) {
    const id = Number(idText);
    if (decision === 'reject') {
      await recovery.reject(interaction.guildId, id, interaction.user.id);
      await interaction.update({
        embeds: [embed('neutral', 'Recovery rejected', `By <@${interaction.user.id}>. Nothing was changed.`)],
        components: [],
      });
      return;
    }
    const confirmed = await confirm(interaction, {
      title: 'Restore these channels now?',
      description: 'I save the current state first, so this can be undone with another recovery.',
      confirmLabel: 'Restore',
    });
    if (!confirmed) return;
    const { record, restored, recreated, failed } = await recovery.approve(
      interaction.guild,
      id,
      interaction.member,
    );
    const summary = success(
      'Recovery finished',
      [
        `${restored} channels restored, ${recreated} created again.`,
        `Approved by <@${interaction.user.id}>.`,
        ...(failed.length > 0 ? [`Failed: ${failed.slice(0, 40).join(', ')}`] : []),
      ].join('\n'),
    ).setFooter({ text: `Case #${record.number}` });
    await interaction.editReply({ embeds: [summary] });
    await interaction.message.edit({ embeds: [summary], components: [] });
  },
});
