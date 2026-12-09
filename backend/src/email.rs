use lettre::{
    AsyncSmtpTransport, AsyncTransport, Tokio1Executor,
    message::{Mailbox, Message, SinglePart},
    transport::smtp::authentication::Credentials,
};

use crate::config::SmtpSettings;

/// Sends a workspace invitation email through the configured SMTP relay.
/// Errors are returned as strings so callers can log and degrade gracefully.
pub async fn send_invitation_email(
    smtp: &SmtpSettings,
    to_email: &str,
    inviter_name: &str,
    workspace_name: &str,
    role: &str,
    invite_url: &str,
) -> Result<(), String> {
    let from: Mailbox = smtp
        .from
        .parse()
        .map_err(|error| format!("invalid SMTP_FROM address: {error}"))?;
    let to: Mailbox = to_email
        .parse()
        .map_err(|error| format!("invalid recipient address {to_email}: {error}"))?;
    let role_label = if role == "admin" {
        "as an admin"
    } else {
        "as a member"
    };
    let body = format!(
        "Hi,\n\n\
         {inviter_name} invited you ({to_email}) to join {workspace_name} on CFTaskTracker {role_label}.\n\n\
         Accept the invitation:\n{invite_url}\n\n\
         The link expires 7 days after it was sent. If you were not expecting this \
         invitation, you can ignore this email.\n"
    );
    let email = Message::builder()
        .from(from)
        .to(to)
        .subject(format!("You've been invited to {workspace_name}"))
        .singlepart(SinglePart::plain(body))
        .map_err(|error| format!("build invitation email: {error}"))?;

    send_message(smtp, email).await
}

/// Sends a password-reset email through the configured SMTP relay.
pub async fn send_password_reset_email(
    smtp: &SmtpSettings,
    to_email: &str,
    display_name: &str,
    reset_url: &str,
) -> Result<(), String> {
    let from: Mailbox = smtp
        .from
        .parse()
        .map_err(|error| format!("invalid SMTP_FROM address: {error}"))?;
    let to: Mailbox = to_email
        .parse()
        .map_err(|error| format!("invalid recipient address {to_email}: {error}"))?;
    let body = format!(
        "Hi {display_name},\n\n\
         Someone (hopefully you) asked to reset the CFTaskTracker password for {to_email}.\n\n\
         Choose a new password:\n{reset_url}\n\n\
         The link expires 1 hour after it was sent and can be used once. \
         If you did not request a reset, you can ignore this email — your \
         password stays unchanged.\n"
    );
    let email = Message::builder()
        .from(from)
        .to(to)
        .subject("Reset your CFTaskTracker password")
        .singlepart(SinglePart::plain(body))
        .map_err(|error| format!("build password-reset email: {error}"))?;

    send_message(smtp, email).await
}

async fn send_message(smtp: &SmtpSettings, email: Message) -> Result<(), String> {
    let builder = if smtp.starttls {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&smtp.host)
            .map_err(|error| format!("connect to SMTP host {}: {error}", smtp.host))?
    } else {
        // Plaintext SMTP without STARTTLS; only sensible for local/trusted relays.
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&smtp.host)
    };
    let mut builder = builder.port(smtp.port);
    if let (Some(username), Some(password)) = (&smtp.username, &smtp.password) {
        builder = builder.credentials(Credentials::new(username.clone(), password.clone()));
    }
    let transport = builder.build();
    transport
        .send(email)
        .await
        .map_err(|error| format!("SMTP delivery failed: {error}"))?;
    Ok(())
}
