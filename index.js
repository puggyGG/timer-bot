
import 'dotenv/config';
import {
  Client,
  GatewayIntentBits,
  Events,
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder,
  PermissionFlagsBits
} from 'discord.js';

import Database from 'better-sqlite3';

const db = new Database('timers.db');

db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    guild_id TEXT PRIMARY KEY,
    creator_role_id TEXT
  );

  CREATE TABLE IF NOT EXISTS timers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    name TEXT NOT NULL,
    duration INTEGER NOT NULL,
    end_time INTEGER NOT NULL,
    role_id TEXT,
    reminders TEXT NOT NULL,
    repeat_enabled INTEGER DEFAULT 0,
    repeat_count INTEGER DEFAULT 0,
    repeat_limit INTEGER DEFAULT 0,
    paused INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sent_reminders (
    timer_id INTEGER NOT NULL,
    reminder_seconds INTEGER NOT NULL,
    cycle INTEGER NOT NULL,
    PRIMARY KEY (timer_id, reminder_seconds, cycle)
  );
`);

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

const timers = db.prepare('SELECT * FROM timers');

function parseDuration(value) {
  const match = value.match(
    /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i
  );

  if (!match || !match[0] || !/^\d/.test(match[0])) {
    return null;
  }

  const seconds =
    Number(match[1] || 0) * 3600 +
    Number(match[2] || 0) * 60 +
    Number(match[3] || 0);

  return seconds > 0 ? seconds : null;
}

function formatDuration(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  return [
    hours ? `${hours}h` : '',
    minutes ? `${minutes}m` : '',
    secs ? `${secs}s` : ''
  ].filter(Boolean).join(' ') || '0s';
}

function hasCreatorPermission(member, guildId) {
  const setting = db.prepare(
    'SELECT creator_role_id FROM settings WHERE guild_id = ?'
  ).get(guildId);

  if (!setting?.creator_role_id) return false;

  return member.roles.cache.has(setting.creator_role_id) ||
    member.permissions.has(PermissionFlagsBits.Administrator);
}

const createTimerModal = new ModalBuilder()
  .setCustomId('create_timer')
  .setTitle('Create a Timer');

const nameInput = new TextInputBuilder()
  .setCustomId('timer_name')
  .setLabel('Timer name')
  .setStyle(TextInputStyle.Short)
  .setMaxLength(80)
  .setRequired(true);

const durationInput = new TextInputBuilder()
  .setCustomId('timer_duration')
  .setLabel('Duration (example: 1h30m)')
  .setStyle(TextInputStyle.Short)
  .setPlaceholder('1h30m')
  .setRequired(true);

const remindersInput = new TextInputBuilder()
  .setCustomId('timer_reminders')
  .setLabel('Advance reminders (example: 30m,5m,45s)')
  .setStyle(TextInputStyle.Short)
  .setPlaceholder('30m, 5m, 1m')
  .setRequired(false);

const repeatInput = new TextInputBuilder()
  .setCustomId('timer_repeat')
  .setLabel('Repeat? Enter yes or no')
  .setStyle(TextInputStyle.Short)
  .setPlaceholder('no')
  .setRequired(true);

createTimerModal.addComponents(
  new ActionRowBuilder().addComponents(nameInput),
  new ActionRowBuilder().addComponents(durationInput),
  new ActionRowBuilder().addComponents(remindersInput),
  new ActionRowBuilder().addComponents(repeatInput)
);

client.once(Events.ClientReady, readyClient => {
  console.log(`Logged in as ${readyClient.user.tag}`);
  processTimers();
  setInterval(processTimers, 1000);
});

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'timer') {
        if (!hasCreatorPermission(
          interaction.member,
          interaction.guildId
        )) {
          return interaction.reply({
            content: 'You do not have permission to create timers.',
            ephemeral: true
          });
        }

        return interaction.showModal(createTimerModal);
      }

      if (interaction.commandName === 'setup') {
        const role = interaction.options.getRole('creator_role');

        db.prepare(`
          INSERT INTO settings (guild_id, creator_role_id)
          VALUES (?, ?)
          ON CONFLICT(guild_id)
          DO UPDATE SET creator_role_id = excluded.creator_role_id
        `).run(interaction.guildId, role.id);

        return interaction.reply({
          content: `Timer creation is now restricted to ${role}.`,
          allowedMentions: { roles: [] },
          ephemeral: true
        });
      }

      if (interaction.commandName === 'timers') {
        const active = db.prepare(
          'SELECT * FROM timers WHERE guild_id = ? AND paused = 0'
        ).all(interaction.guildId);

        const embed = new EmbedBuilder()
          .setTitle('Active Server Timers')
          .setColor(0x3498db);

        if (!active.length) {
          embed.setDescription('There are no active timers.');
        } else {
          for (const timer of active.slice(0, 25)) {
            const remaining = Math.max(
              0,
              Math.ceil((timer.end_time - Date.now()) / 1000)
            );

            embed.addFields({
              name: timer.name,
              value: `Time remaining: ${formatDuration(remaining)}\nCreated by: <@${timer.creator_id}>`
            });
          }
        }

        return interaction.reply({ embeds: [embed] });
      }

      if (interaction.commandName === 'help') {
        return interaction.reply({
          content:
            '**Server Timer Help**\n' +
            '`/timer` - Create a timer\n' +
            '`/timers` - View active timers\n' +
            '`/setup` - Configure creator permissions',
          ephemeral: true
        });
      }
    }

    if (interaction.isModalSubmit() &&
        interaction.customId === 'create_timer') {

      const name = interaction.fields.getTextInputValue('timer_name');
      const durationText = interaction.fields.getTextInputValue('timer_duration');
      const reminderText = interaction.fields.getTextInputValue('timer_reminders');
      const repeatText = interaction.fields.getTextInputValue('timer_repeat');

      const duration = parseDuration(durationText);

      if (!duration || duration > 31536000) {
        return interaction.reply({
          content: 'Invalid duration. Use formats like 30m, 1h30m, or 45s. Maximum is one year.',
          ephemeral: true
        });
      }

      const reminders = reminderText
        .split(',')
        .map(value => value.trim())
        .filter(Boolean)
        .map(parseDuration);

      if (reminders.some(value => !value || value >= duration)) {
        return interaction.reply({
          content: 'One or more reminders are invalid or longer than the timer.',
          ephemeral: true
        });
      }

      if (reminders.length > 20) {
        return interaction.reply({
          content: 'You can add up to 20 advance reminders.',
          ephemeral: true
        });
      }

      const repeat = repeatText.toLowerCase() === 'yes';

      const roleSelect = new ActionRowBuilder().addComponents(
        new (await import('discord.js')).RoleSelectMenuBuilder()
          .setCustomId('timer_role')
          .setPlaceholder('Choose a role to ping (optional)')
          .setMinValues(0)
          .setMaxValues(1)
      );

      const confirm = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('timer_confirm')
          .setLabel('Create Timer')
          .setStyle(ButtonStyle.Success)
      );

      const pending = {
        name,
        duration,
        reminders,
        repeat,
        creator: interaction.user.id,
        guild: interaction.guildId,
        channel: interaction.channelId
      };

      pendingTimers.set(interaction.user.id, pending);

      return interaction.reply({
        content:
          `**Timer:** ${name}\n` +
          `**Duration:** ${formatDuration(duration)}\n` +
          `**Reminders:** ${reminders.length ? reminders.map(formatDuration).join(', ') : 'None'}\n` +
          `**Repeating:** ${repeat ? 'Yes' : 'No'}\n\n` +
          'Choose a notification role, then create your timer.',
        components: [roleSelect, confirm],
        ephemeral: true
      });
    }

    if (interaction.isRoleSelectMenu() &&
        interaction.customId === 'timer_role') {
      const pending = pendingTimers.get(interaction.user.id);

      if (!pending) {
        return interaction.reply({
          content: 'Your timer setup expired. Please start again.',
          ephemeral: true
        });
      }

      pending.role = interaction.values[0] || null;

      return interaction.update({
        content: interaction.message.content.replace(
          /Selected notification role:.*$/m,
          ''
        ) + `\nSelected notification role: ${pending.role ? `<@&${pending.role}>` : 'None'}`,
        components: interaction.message.components
      });
    }

    if (interaction.isButton() &&
        interaction.customId === 'timer_confirm') {
      const pending = pendingTimers.get(interaction.user.id);

      if (!pending) {
        return interaction.reply({
          content: 'Your timer setup expired. Please start again.',
          ephemeral: true
        });
      }

      const now = Date.now();

      const result = db.prepare(`
        INSERT INTO timers (
          guild_id, channel_id, creator_id, name,
          duration, end_time, role_id, reminders,
          repeat_enabled, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        pending.guild,
        pending.channel,
        pending.creator,
        pending.name,
        pending.duration,
        now + pending.duration * 1000,
        pending.role || null,
        JSON.stringify(pending.reminders),
        pending.repeat ? 1 : 0,
        now
      );

      pendingTimers.delete(interaction.user.id);

      return interaction.update({
        content: `Timer **${pending.name}** created! ID: ${result.lastInsertRowid}`,
        components: []
      });
    }
  } catch (error) {
    console.error(error);

    const response = {
      content: 'Something went wrong. Check the bot console for details.',
      ephemeral: true
    };

    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(response).catch(() => {});
    } else {
      await interaction.reply(response).catch(() => {});
    }
  }
});

const pendingTimers = new Map();

async function processTimers() {
  const now = Date.now();

  const active = db.prepare(
    'SELECT * FROM timers WHERE paused = 0'
  ).all();

  for (const timer of active) {
    const remaining = Math.ceil((timer.end_time - now) / 1000);
    const reminders = JSON.parse(timer.reminders);

    for (const reminder of reminders) {
      if (remaining <= reminder && remaining > 0) {
        const cycle = timer.repeat_count;

        const alreadySent = db.prepare(`
          SELECT 1 FROM sent_reminders
          WHERE timer_id = ? AND reminder_seconds = ? AND cycle = ?
        `).get(timer.id, reminder, cycle);

        if (!alreadySent) {
          await sendNotification(
            timer,
            `**${timer.name}** has ${formatDuration(reminder)} remaining!`
          );

          db.prepare(`
            INSERT OR IGNORE INTO sent_reminders
            VALUES (?, ?, ?)
          `).run(timer.id, reminder, cycle);
        }
      }
    }

    if (remaining <= 0) {
      await sendNotification(
        timer,
        `⏰ **${timer.name}** has finished!`
      );

      if (timer.repeat_enabled) {
        db.prepare(`
          UPDATE timers
          SET end_time = ?, repeat_count = repeat_count + 1
          WHERE id = ?
        `).run(now + timer.duration * 1000, timer.id);
      } else {
        db.prepare('DELETE FROM timers WHERE id = ?').run(timer.id);
        db.prepare('DELETE FROM sent_reminders WHERE timer_id = ?').run(timer.id);
      }
    }
  }
}

async function sendNotification(timer, message) {
  try {
    const channel = await client.channels.fetch(timer.channel_id);

    if (!channel?.isTextBased()) return;

    await channel.send({
      content: `${timer.role_id ? `<@&${timer.role_id}> ` : ''}${message}`,
      allowedMentions: {
        roles: timer.role_id ? [timer.role_id] : [],
        users: []
      }
    });
  } catch (error) {
    console.error('Notification failed:', error);
  }
}

client.login(process.env.DISCORD_TOKEN);
