"""Experimental tool boundary. No model, task names, authority labels or private tests."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Arguments:
    required: tuple[str, ...]
    optional: tuple[str, ...] = ()

    def __post_init__(self):
        names = self.required + self.optional
        if (
            not self.required
            or not all(type(k) is str and k for k in names)
            or len(set(names)) != len(names)
        ):
            raise ValueError("ambiguous tool signature")

    def read(self, args, invoke, *, validate=None):
        """Only a valid call can produce a reading. A tool may supply its own public validator."""
        if type(args) is not dict or not set(self.required) <= args.keys() <= set(
            self.required + self.optional
        ):
            return dict(
                kind="invalid_arguments", required=list(self.required), optional=list(self.optional)
            )
        if validate is not None:
            error = validate(args)
            if error is not None:
                if type(error) is not str or not error:
                    raise ValueError("invalid diagnostic")
                return dict(kind="invalid_arguments", reason=error)
        return dict(kind="read", readings=invoke(args))
