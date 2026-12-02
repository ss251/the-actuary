use anchor_lang::prelude::*;

declare_id!("DXdJ14iAQM3daXhY5wLKGsTvsYxPi97kXKoPZsoWiNob");

pub const LEDGER_SEED: &[u8] = b"ledger";
pub const MODEL_SEED: &[u8] = b"model";
pub const BATCH_SEED: &[u8] = b"batch";

#[program]
pub mod actuary {
    use super::*;

    pub fn init_ledger(ctx: Context<InitLedger>) -> Result<()> {
        let ledger = &mut ctx.accounts.ledger;
        ledger.authority = ctx.accounts.authority.key();
        ledger.batch_count = 0;
        ledger.model_count = 0;
        ledger.bump = ctx.bumps.ledger;
        Ok(())
    }

    pub fn register_model(ctx: Context<RegisterModel>, model_hash: [u8; 32], label: [u8; 32]) -> Result<()> {
        let ledger = &mut ctx.accounts.ledger;
        let model = &mut ctx.accounts.model;
        model.ledger = ledger.key();
        model.model_hash = model_hash;
        model.label = label;
        model.version = ledger.model_count;
        model.registered_at = Clock::get()?.unix_timestamp;
        model.bump = ctx.bumps.model;
        ledger.model_count = ledger.model_count.checked_add(1).ok_or(ActuaryError::Overflow)?;
        emit!(ModelRegistered {
            ledger: ledger.key(),
            model_hash,
            version: model.version,
            registered_at: model.registered_at,
        });
        Ok(())
    }

    pub fn commit_batch(
        ctx: Context<CommitBatch>,
        root: [u8; 32],
        count: u32,
        window_start: i64,
        window_end: i64,
    ) -> Result<()> {
        require!(count > 0, ActuaryError::EmptyBatch);
        let clock = Clock::get()?;
        require!(
            window_start <= window_end && window_end <= clock.unix_timestamp,
            ActuaryError::BadWindow
        );
        let ledger = &mut ctx.accounts.ledger;
        let batch = &mut ctx.accounts.batch;
        batch.ledger = ledger.key();
        batch.batch_id = ledger.batch_count;
        batch.root = root;
        batch.model_hash = ctx.accounts.model.model_hash;
        batch.count = count;
        batch.window_start = window_start;
        batch.window_end = window_end;
        batch.committed_at = clock.unix_timestamp;
        batch.committed_slot = clock.slot;
        batch.resolutions = [Resolution::default(); 2];
        batch.bump = ctx.bumps.batch;
        ledger.batch_count = ledger.batch_count.checked_add(1).ok_or(ActuaryError::Overflow)?;
        emit!(BatchCommitted {
            ledger: batch.ledger,
            batch_id: batch.batch_id,
            root,
            model_hash: batch.model_hash,
            count,
            committed_at: batch.committed_at,
        });
        Ok(())
    }

    pub fn resolve_batch(
        ctx: Context<ResolveBatch>,
        horizon_hours: u16,
        outcomes_root: [u8; 32],
        resolved: u32,
        survived: u32,
        brier_e6: u32,
    ) -> Result<()> {
        let index = match horizon_hours {
            24 => 0,
            72 => 1,
            _ => return err!(ActuaryError::BadHorizon),
        };
        let now = Clock::get()?.unix_timestamp;
        let batch = &mut ctx.accounts.batch;
        require!(horizon_passed(now, batch.committed_at, horizon_hours), ActuaryError::TooEarly);
        require!(batch.resolutions[index].resolved_at == 0, ActuaryError::AlreadyResolved);
        require!(resolved <= batch.count && survived <= resolved, ActuaryError::BadCounts);
        require!(brier_e6 <= 1_000_000, ActuaryError::BadCounts);
        batch.resolutions[index] = Resolution {
            outcomes_root,
            resolved,
            survived,
            brier_e6,
            resolved_at: now,
        };
        emit!(BatchResolved {
            ledger: batch.ledger,
            batch_id: batch.batch_id,
            horizon_hours,
            outcomes_root,
            resolved,
            survived,
            brier_e6,
        });
        Ok(())
    }
}

pub fn horizon_passed(now: i64, committed_at: i64, horizon_hours: u16) -> bool {
    now >= committed_at + i64::from(horizon_hours) * 3600
}

#[derive(Accounts)]
pub struct InitLedger<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = authority,
        space = 8 + Ledger::INIT_SPACE,
        seeds = [LEDGER_SEED, authority.key().as_ref()],
        bump
    )]
    pub ledger: Account<'info, Ledger>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(model_hash: [u8; 32])]
pub struct RegisterModel<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        mut,
        has_one = authority,
        seeds = [LEDGER_SEED, authority.key().as_ref()],
        bump = ledger.bump
    )]
    pub ledger: Account<'info, Ledger>,
    #[account(
        init,
        payer = authority,
        space = 8 + Model::INIT_SPACE,
        seeds = [MODEL_SEED, ledger.key().as_ref(), model_hash.as_ref()],
        bump
    )]
    pub model: Account<'info, Model>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CommitBatch<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        mut,
        has_one = authority,
        seeds = [LEDGER_SEED, authority.key().as_ref()],
        bump = ledger.bump
    )]
    pub ledger: Account<'info, Ledger>,
    #[account(
        has_one = ledger,
        seeds = [MODEL_SEED, ledger.key().as_ref(), model.model_hash.as_ref()],
        bump = model.bump
    )]
    pub model: Account<'info, Model>,
    #[account(
        init,
        payer = authority,
        space = 8 + Batch::INIT_SPACE,
        seeds = [BATCH_SEED, ledger.key().as_ref(), &ledger.batch_count.to_le_bytes()],
        bump
    )]
    pub batch: Account<'info, Batch>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ResolveBatch<'info> {
    pub authority: Signer<'info>,
    #[account(
        has_one = authority,
        seeds = [LEDGER_SEED, authority.key().as_ref()],
        bump = ledger.bump
    )]
    pub ledger: Account<'info, Ledger>,
    #[account(
        mut,
        has_one = ledger,
        seeds = [BATCH_SEED, ledger.key().as_ref(), &batch.batch_id.to_le_bytes()],
        bump = batch.bump
    )]
    pub batch: Account<'info, Batch>,
}

#[account]
#[derive(InitSpace)]
pub struct Ledger {
    pub authority: Pubkey,
    pub batch_count: u64,
    pub model_count: u32,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Model {
    pub ledger: Pubkey,
    pub model_hash: [u8; 32],
    pub label: [u8; 32],
    pub version: u32,
    pub registered_at: i64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace)]
pub struct Resolution {
    pub outcomes_root: [u8; 32],
    pub resolved: u32,
    pub survived: u32,
    pub brier_e6: u32,
    pub resolved_at: i64,
}

#[account]
#[derive(InitSpace)]
pub struct Batch {
    pub ledger: Pubkey,
    pub batch_id: u64,
    pub root: [u8; 32],
    pub model_hash: [u8; 32],
    pub count: u32,
    pub window_start: i64,
    pub window_end: i64,
    pub committed_at: i64,
    pub committed_slot: u64,
    pub resolutions: [Resolution; 2],
    pub bump: u8,
}

#[event]
pub struct ModelRegistered {
    pub ledger: Pubkey,
    pub model_hash: [u8; 32],
    pub version: u32,
    pub registered_at: i64,
}

#[event]
pub struct BatchCommitted {
    pub ledger: Pubkey,
    pub batch_id: u64,
    pub root: [u8; 32],
    pub model_hash: [u8; 32],
    pub count: u32,
    pub committed_at: i64,
}

#[event]
pub struct BatchResolved {
    pub ledger: Pubkey,
    pub batch_id: u64,
    pub horizon_hours: u16,
    pub outcomes_root: [u8; 32],
    pub resolved: u32,
    pub survived: u32,
    pub brier_e6: u32,
}

#[error_code]
pub enum ActuaryError {
    #[msg("A batch must hold at least one forecast")]
    EmptyBatch,
    #[msg("The forecast window must be closed and end no later than now")]
    BadWindow,
    #[msg("Horizon must be 24 or 72 hours")]
    BadHorizon,
    #[msg("The horizon has not passed since this batch was committed")]
    TooEarly,
    #[msg("This horizon is already resolved")]
    AlreadyResolved,
    #[msg("Counts are inconsistent")]
    BadCounts,
    #[msg("Counter overflow")]
    Overflow,
}

#[cfg(test)]
mod tests {
    use super::horizon_passed;

    #[test]
    fn horizons_count_from_the_commit() {
        let committed = 1_796_227_547;
        assert!(!horizon_passed(committed, committed, 24));
        assert!(!horizon_passed(committed + 24 * 3600 - 1, committed, 24));
        assert!(horizon_passed(committed + 24 * 3600, committed, 24));
        assert!(!horizon_passed(committed + 72 * 3600 - 1, committed, 72));
        assert!(horizon_passed(committed + 72 * 3600, committed, 72));
    }
}
