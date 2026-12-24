import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  EmbedBuilder,
  MessageFlags,
  type BaseMessageOptions,
  type ButtonInteraction,
  type RepliableInteraction,
} from 'discord.js';

export const COLORS = {
  info: 0x5865f2,
  success: 0x57f287,
  warning: 0xfee75c,
  danger: 0xed4245,
  neutral: 0x99aab5,
} as const;
export type Tone = keyof typeof COLORS;

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).toWellFormed()}…`;
}

export function embed(tone: Tone, title: string, description?: string): EmbedBuilder {
  const builder = new EmbedBuilder().setColor(COLORS[tone]).setTitle(truncate(title, 256));
  return description ? builder.setDescription(truncate(description, 4096)) : builder;
}

export const success = (title: string, description?: string) => embed('success', title, description);
export const failure = (description: string) => embed('danger', 'That did not work', description);

/** Answers an interaction whatever state it is in. */
export async function respond(
  interaction: RepliableInteraction,
  content: EmbedBuilder | BaseMessageOptions,
  options: { ephemeral?: boolean } = {},
): Promise<void> {
  const payload = content instanceof EmbedBuilder ? { embeds: [content] } : content;
  if (interaction.deferred) {
    await interaction.editReply(payload);
  } else if (interaction.replied) {
    await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
  } else {
    await interaction.reply({
      ...payload,
      ...(options.ephemeral !== false && { flags: MessageFlags.Ephemeral }),
    });
  }
}

/** Component ids that a waiting command collects itself, so the dispatcher leaves them alone. */
export const LOCAL_COMPONENT = 'local';

/** Asks the caller to confirm. Resolves false when they cancel or do not answer within a minute. */
export async function confirm(
  interaction: RepliableInteraction,
  question: { title: string; description: string; confirmLabel: string },
): Promise<boolean> {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${LOCAL_COMPONENT}:yes:${interaction.id}`)
      .setLabel(question.confirmLabel)
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`${LOCAL_COMPONENT}:no:${interaction.id}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary),
  );
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
  const message = await interaction.editReply({
    embeds: [embed('warning', question.title, question.description)],
    components: [row],
  });
  let answer: ButtonInteraction | undefined;
  try {
    answer = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      time: 60_000,
      filter: (press) => press.user.id === interaction.user.id && press.customId.endsWith(interaction.id),
    });
    await answer.deferUpdate();
  } catch {
    // Nobody answered. Fall through to the cancelled state.
  }
  const confirmed = answer?.customId.startsWith(`${LOCAL_COMPONENT}:yes`) ?? false;
  await interaction.editReply({
    embeds: [
      confirmed ? embed('info', 'Working on it') : embed('neutral', 'Cancelled', 'Nothing was changed.'),
    ],
    components: [],
  });
  return confirmed;
}

/** Previous and next buttons. `idFor` must return a component id for a page number. */
export function pageButtons(page: number, pages: number, idFor: (page: number) => string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${idFor(page - 1)}:prev`)
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 0),
    new ButtonBuilder()
      .setCustomId(`${idFor(page + 1)}:next`)
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= pages - 1),
  );
}
