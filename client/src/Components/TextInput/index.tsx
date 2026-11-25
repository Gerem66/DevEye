import React from 'react';

import styles from './style.module.css';

import type { InputHTMLAttributes, DetailedHTMLProps } from 'react';

type CustomHTMLProps = DetailedHTMLProps<InputHTMLAttributes<HTMLInputElement>, HTMLInputElement>;
type TextInputProps = CustomHTMLProps & {
    enableShowHideButton?: boolean;
    /** Le champ passe au rouge et ce message se lit dessous. */
    error?: string;
    /** Le rouge seul, pour un écran qui affiche lui-même le message. */
    invalid?: boolean;
    /** Une croix « Effacer » dans le champ tant qu'il a une valeur. */
    onClear?: () => void;
};

/** Les champs dont le navigateur de bureau dessine déjà sa propre croix, mais pas le mobile. */
const NATIVE_CLEAR_ON_DESKTOP = new Set(['date', 'datetime-local', 'time', 'month', 'week']);

const TextInput = React.forwardRef<HTMLInputElement, TextInputProps>((props, ref) => {
    const [hidden, setHidden] = React.useState(true);

    const { enableShowHideButton, className, type, value, error, invalid, onClear, ...rest } = props;
    const errorId = React.useId();
    const failed = Boolean(error) || invalid === true;
    const describedBy = [rest['aria-describedby'], error ? errorId : undefined].filter(Boolean).join(' ');
    const clearable =
        onClear !== undefined && !rest.disabled && !rest.readOnly && value !== undefined && String(value) !== '';
    const touchOnly = type !== undefined && NATIVE_CLEAR_ON_DESKTOP.has(type);
    const classes = `${styles.input} ${enableShowHideButton ? styles['input-with-btn'] : ''} ${
        clearable ? (touchOnly ? styles['input-with-clear-touch'] : styles['input-with-clear']) : ''
    } ${className || ''} ${failed ? styles['input-error'] : ''}`;

    React.useEffect(() => {
        if (type === 'password' && value === '' && !hidden) {
            setHidden(true);
        }
    }, [value]);

    return (
        <div>
            <div className={styles['input-container']}>
                <input
                    ref={ref}
                    type={type === 'password' ? (hidden ? 'password' : 'text') : type}
                    className={classes}
                    value={value}
                    aria-invalid={failed || undefined}
                    {...rest}
                    aria-describedby={describedBy || undefined}
                />
                {!enableShowHideButton ? null : (
                    <i
                        className={`icon ${hidden ? 'icon-eye-open' : 'icon-eye-close'} ${styles['input-show-hide-btn']}`}
                        onClick={() => setHidden(!hidden)}
                    />
                )}
                {clearable && (
                    <button
                        type='button'
                        className={`${styles['input-clear-btn']} ${touchOnly ? styles['input-clear-touch'] : ''}`}
                        aria-label='Effacer'
                        title='Effacer'
                        onClick={onClear}
                    >
                        <span className='icon icon-x' aria-hidden='true' />
                    </button>
                )}
            </div>
            {error && (
                <p id={errorId} className={styles['input-error-text']} role='alert'>
                    {error}
                </p>
            )}
        </div>
    );
});

TextInput.displayName = 'TextInput';

export default TextInput;
